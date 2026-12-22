import { posix } from 'node:path'
import { parse } from 'unbash'

export const MAC_CHROME_GUIDANCE = 'For local Chrome or Chromium on macOS, including scripts, keep the original HOME to avoid repeated Keychain dialogs. '
  + 'Use a dedicated writable --user-data-dir and keep the browser sandbox enabled. '
  + 'If permissions block startup, use the normal approval flow or report the failure. Do not retry with a temporary HOME.'

const CHROME = /(?:^|\/)(?:Google Chrome(?: Canary| Beta| Dev| for Testing)?|Chromium|google-chrome(?:-stable)?|chrome)$/iu

/** Visit executable positions only. Redirections (including heredocs) and word contents are data.
 * @param {import('unbash').ParsedScript} script
 */
function* simpleCommands(script) {
  for (const { command, background } of script.commands) {
    for (const node of command.type === 'AndOr' ? command.commands : [command]) {
      const pipeline = node.type === 'Pipeline'
      for (const cmd of pipeline ? node.commands : [node]) {
        if (cmd.type === 'Command') yield { cmd, isolated: !!background || pipeline }
      }
    }
  }
}

function homePath(value) {
  return value.startsWith('/') && !value.split('/').includes('..')
    ? posix.normalize(value).replace(/\/$/u, '') || '/'
    : value
}

/**
 * Track direct assignments and simple aliases within one request, without executing expansions.
 * This is a retry hint, not an authorization check. Defer unsupported scripts to the usual Bash policy.
 * @param {string} command
 * @param {string | undefined} home
 */
export function changesChromeHome(command, home) {
  if (!command.includes('HOME=') || !/chrom(?:e|ium)/iu.test(command)) return false
  let script
  try {
    script = parse(command)
  } catch {
    return false
  }
  if (script.errors?.length) return false
  const original = home ?? '$HOME'
  const variables = new Map([['HOME', original]])
  const resolve = word => {
    const match = /^\$(?:\{(\w+)\}|(\w+))(\/.*)?$/u.exec(word)
    if (!match) return word
    const value = variables.get(match[1] ?? match[2] ?? '')
    return value === undefined ? word : value + (match[3] ?? '')
  }

  for (const { cmd, isolated } of simpleCommands(script)) {
    const assignments = new Map()
    for (const item of cmd.prefix) {
      if (item.type === 'Assignment' && item.value.type === 'Word') assignments.set(item.name, resolve(item.value.value))
    }
    let executable = resolve(cmd.name?.value ?? '')
    const exporting = executable === 'export'
    const env = executable === 'env' || executable === '/usr/bin/env'
    let index = 0
    if (exporting || env) {
      for (const arg of cmd.args) {
        if (arg.type === 'Assignment' && arg.value.type === 'Word') {
          assignments.set(arg.name, resolve(arg.value.value))
        } else if (arg.type === 'Word' && /^[A-Za-z_]\w*=/u.test(arg.value)) {
          const equal = arg.value.indexOf('=')
          assignments.set(arg.value.slice(0, equal), resolve(arg.value.slice(equal + 1)))
        } else break
        index++
      }
    }
    if (!cmd.name || exporting) {
      if (!isolated) for (const [key, value] of assignments) variables.set(key, value)
      continue
    }
    if (env) {
      const program = cmd.args[index++]
      if (program?.type !== 'Word') continue
      executable = resolve(program.value)
    }
    if (!CHROME.test(executable)) continue
    const option = cmd.args[index]
    if (option?.type === 'Word' && ['--version', '--help'].includes(option.value)) continue
    const effectiveHome = assignments.get('HOME') ?? variables.get('HOME') ?? original
    if (homePath(effectiveHome) !== homePath(original)) return true
  }
  return false
}

/**
 * Only desktop agents dispatching local Bash calls should receive this policy.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {NodeJS.Platform} [platform]
 */
export function installMacChromePolicy(ctx, platform = process.platform) {
  if (platform !== 'darwin' || process.env.DSH_WEB_RUNTIME === '1') return
  return ctx.inject(['tools', 'systemPrompt'], scope => {
    scope.systemPrompt.section({
      name: 'enterprise:mac-chrome',
      order: scope.systemPrompt.getSectionOrder('TOOL_BASH'),
      text: MAC_CHROME_GUIDANCE
    })
    scope.tools.guard(exec => {
      if (exec.name !== 'bash' || !exec.agent || exec.environment !== undefined || exec.host !== undefined) return
      const command = exec.arguments?.command
      if (typeof command === 'string' && changesChromeHome(command, process.env.HOME)) {
        return 'Chrome launch blocked before execution. ' + MAC_CHROME_GUIDANCE
      }
    })
  })
}
