import { posix } from 'node:path'
import { parse } from 'unbash'

export const MAC_CHROME_GUIDANCE = 'For local Chrome or Chromium on macOS, including scripts, keep the original HOME to avoid repeated Keychain dialogs. '
  + 'Use a dedicated writable --user-data-dir and keep the browser sandbox enabled. '
  + 'If permissions block startup, use the normal approval flow or report the failure. Do not retry with a temporary HOME.'

const CHROME = /(?:^|\/)(?:Google Chrome(?: Canary| Beta| Dev| for Testing)?|Chromium|google-chrome(?:-stable)?|chrome)$/iu

// At a join, only keep assignments that agree on every reachable path.
// An absent map represents a path that Bash will skip.
function commonVariables(left, right) {
  if (!left || left === right) return right
  if (!right) return left
  const shared = new Map()
  for (const [name, value] of left) {
    if (right.get(name) === value) shared.set(name, value)
  }
  return shared
}

// Only infer built-in exit statuses. Never run a command to evaluate a condition.
/** @param {import('unbash').PipelineNode} node */
function knownStatus(node) {
  if (node.type === 'Pipeline') {
    if (node.commands.length !== 1) return
    const status = knownStatus(node.commands[0])
    const negated = node.prefixes.filter(prefix => prefix.type === 'Negation').length % 2
    return negated && status !== undefined ? !status : status
  }
  if (node.type !== 'Command' || node.redirects.length) return
  if (node.name?.value === 'false') return false
  if (node.name?.value === 'true' || node.name?.value === ':') return true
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
  let variables = new Map([['HOME', original]])
  for (const { command: statement, background } of script.commands) {
    const nodes = statement.type === 'AndOr' ? statement.commands : [statement]
    const operators = statement.type === 'AndOr' ? statement.operators : []
    let success
    let failure
    for (const [index, node] of nodes.entries()) {
      // Bash evaluates && and || left-to-right. Preserve the skipped arm's state.
      const op = operators[index - 1]
      const input = op === '&&' ? success : op === '||' ? failure : variables
      if (!input) continue
      // A background list and an uncertain branch must not mutate the other path.
      const fork = index === 0 ? background : success === failure
      const scope = fork ? new Map(input) : input
      const commands = node.type === 'Pipeline' ? node.commands : [node]
      for (const cmd of commands) {
        if (cmd.type === 'Command' && inspectCommand(cmd, scope, commands.length > 1, original)) return true
      }
      const status = knownStatus(node)
      success = commonVariables(op === '||' ? success : undefined, status === false ? undefined : scope)
      failure = commonVariables(op === '&&' ? failure : undefined, status === true ? undefined : scope)
    }
    if (!background) variables = commonVariables(success, failure)
  }
  return false
}

/**
 * Track assignments and inspect executable positions, never heredoc bodies or redirects.
 * @param {import('unbash').Command} cmd
 * @param {Map<string, string>} variables
 * @param {boolean} isolated
 * @param {string} original
 */
function inspectCommand(cmd, variables, isolated, original) {
  const resolve = (word, raw) => {
    // The parsed value loses quotes. Only an unquoted tilde expands in an assignment.
    if (raw === '~' || raw?.startsWith('~/')) return (variables.get('HOME') ?? original) + word.slice(1)
    const match = /^\$(?:\{(\w+)\}|(\w+))(\/.*)?$/u.exec(word)
    if (!match) return word
    const value = variables.get(match[1] ?? match[2] ?? '')
    return value === undefined ? word : value + (match[3] ?? '')
  }

  const assignments = new Map()
  for (const item of cmd.prefix) {
    if (item.type === 'Assignment' && item.value.type === 'Word') assignments.set(item.name, resolve(item.value.value, item.value.text))
  }
  let executable = resolve(cmd.name?.value ?? '')
  let index = 0
  if (executable === 'command') {
    if (cmd.args[index]?.value === '-p') index++
    if (cmd.args[index]?.value === '--') index++
    // -v and -V query a name without launching it.
    const program = cmd.args[index++]
    if (program?.type !== 'Word' || program.value.startsWith('-')) return false
    executable = resolve(program.value)
  }
  const exporting = executable === 'export'
  const env = executable === 'env' || executable === '/usr/bin/env'
  if (exporting || env) {
    for (const arg of cmd.args.slice(index)) {
      if (arg.type === 'Assignment' && arg.value.type === 'Word') {
        assignments.set(arg.name, resolve(arg.value.value, arg.value.text))
      } else if (arg.type === 'Word' && /^[A-Za-z_]\w*=/u.test(arg.value)) {
        const equal = arg.value.indexOf('=')
        assignments.set(arg.value.slice(0, equal), resolve(arg.value.slice(equal + 1), arg.text.slice(equal + 1)))
      } else break
      index++
    }
  }
  if (!cmd.name || exporting) {
    if (!isolated) for (const [key, value] of assignments) variables.set(key, value)
    return false
  }
  if (env) {
    const program = cmd.args[index++]
    if (program?.type !== 'Word') return false
    executable = resolve(program.value)
  }
  if (!CHROME.test(executable)) return false
  const option = cmd.args[index]
  if (option?.type === 'Word' && ['--version', '--help'].includes(option.value)) return false
  const effectiveHome = assignments.get('HOME') ?? variables.get('HOME') ?? original
  return homePath(effectiveHome) !== homePath(original)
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
