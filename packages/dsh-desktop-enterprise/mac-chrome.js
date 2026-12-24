import { posix } from 'node:path'
import { parse } from 'unbash'

export const MAC_CHROME_GUIDANCE = 'For local Chrome or Chromium on macOS, including scripts, keep the original HOME to avoid repeated Keychain dialogs. '
  + 'Use a dedicated writable --user-data-dir and keep the browser sandbox enabled. '
  + 'If permissions block startup, use the normal approval flow or report the failure. Do not retry with a temporary HOME.'

const CHROME = /(?:^|\/)(?:Google Chrome(?: Canary| Beta| Dev| for Testing)?|Chromium|google-chrome(?:-stable)?|chrome)$/iu

// Bash drops the export attribute on unset. A later ordinary assignment
// restores the shell variable but does not put HOME back into a child process.
const unexportedHome = Symbol('unexported HOME')

// The local runner starts a fresh /bin/bash -c. In macOS Bash 3.2, a
// preceding builtin (notably unset) makes earlier temporary assignments
// visible to later RHS expansions. An external command clears that state.
const previousBuiltin = Symbol('previous builtin')
const builtins = new Set('false true : cd pwd echo printf read test [ export unset declare typeset readonly set shopt eval let shift local source . umask ulimit wait trap'.split(' '))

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
  if (!/\bHOME\b/u.test(command) || !/chrom(?:e|ium)/iu.test(command)) return false
  let script
  try {
    script = parse(command)
  } catch {
    return false
  }
  if (script.errors?.length) return false
  const original = home ?? '$HOME'
  return !inspectList(script, new Map([['HOME', original]]), { original, replays: 32 })
}

// Return the surviving variables, or undefined when an actual launch was found.
function inspectList(script, variables, state) {
  for (const { command: statement, background } of script.commands) {
    const nodes = statement.type === 'AndOr' ? statement.commands : [statement]
    const operators = statement.type === 'AndOr' ? statement.operators : []
    let success
    let failure
    for (const [index, node] of nodes.entries()) {
      const op = operators[index - 1]
      const input = op === '&&' ? success : op === '||' ? failure : variables
      if (!input) continue
      // A background list and an uncertain branch must not mutate the other path.
      const fork = index === 0 ? background : success === failure
      let scope = fork ? new Map(input) : input
      const commands = node.type === 'Pipeline' ? node.commands : [node]
      for (const cmd of commands) {
        const result = inspectNode(cmd, commands.length > 1 ? new Map(scope) : scope, state)
        if (!result) return
        if (commands.length === 1) scope = result
      }
      const status = knownStatus(node)
      success = commonVariables(op === '||' ? success : undefined, status === false ? undefined : scope)
      failure = commonVariables(op === '&&' ? failure : undefined, status === true ? undefined : scope)
    }
    if (!background) variables = commonVariables(success, failure)
  }
  return variables
}

function clauseStatus(clause) {
  const last = clause.commands.at(-1)
  if (last && !last.background) return knownStatus(last.command)
}

function inspectNode(node, scope, state) {
  switch (node.type) {
    case 'Command':
      return inspectCommand(node, scope, state) ? undefined : scope
    case 'Redirected':
      return inspectNode(node.command, scope, state)
    case 'BraceGroup':
      return inspectList(node.body, scope, state)
    case 'Subshell':
      return inspectList(node.body, new Map(scope), state) && scope
    case 'If': {
      let joined
      for (const branch of [node, ...node.elif]) {
        scope = inspectList(branch.clause, scope, state)
        if (!scope) return
        const status = clauseStatus(branch.clause)
        if (status === false) continue
        const then = inspectList(branch.then, new Map(scope), state)
        if (!then) return
        joined = commonVariables(joined, then)
        if (status === true) return joined
      }
      const other = node.else ? inspectList(node.else, scope, state) : scope
      return other && commonVariables(joined, other)
    }
    case 'For':
    case 'ArithmeticFor':
    case 'While':
      return inspectLoop(node, scope, state)
    default:
      return scope
  }
}

function inspectLoop(node, scope, state) {
  const words = node.type === 'For' ? node.wordlist : undefined
  if (words?.length === 0) return scope
  if (words?.some(word => launchesInExpansion(word.parts, scope, state))) return
  // Bash expands the list before the first iteration. Carry assignments to later
  // iterations, sharing one replay budget across nested loops to bound the work.
  let loop = new Map(scope)
  for (let i = 0; i < (words?.length ?? 2); i++) {
    if (i) {
      if (!state.replays) return commonVariables(scope, loop)
      state.replays--
    }
    if (node.type === 'While') {
      loop = inspectList(node.clause, loop, state)
      if (!loop || clauseStatus(node.clause) === (node.kind === 'until')) return loop
    }
    if (node.type === 'For') {
      if (words) loop.set(node.name.value, resolveWord(words[i], scope))
      else loop.delete(node.name.value)
    }
    loop = inspectList(node.body, loop, state)
    if (!loop) return
  }
  // A quoted literal guarantees an iteration even when it is the empty string.
  const definite = words?.some(word => !word.parts || word.parts.some(part =>
    part.type === 'Literal' || part.type === 'SingleQuoted' || (part.type === 'DoubleQuoted' && !part.text.includes('$@'))))
  return definite ? loop : commonVariables(scope, loop)
}

// Recognize only a plain lookup. Never run the substitution or search the user's PATH.
function lookupProgram(script) {
  if (script?.commands.length !== 1) return
  const [{ command, background }] = script.commands
  if (background || command.type !== 'Command' || command.prefix.length || command.redirects.length) return
  const name = command.name?.value
  const lookup = name === 'command' && command.args.length === 2 && command.args[0].value === '-v'
  if (!lookup && !(name === 'which' && command.args.length === 1)) return
  const program = command.args.at(-1)
  if (program.type === 'Word' && CHROME.test(program.value)) return program.value
}

// Repeated assignments such as x=$x$x must not grow without bound in the Host.
function expandParts(parts, variables) {
  let value = ''
  for (const part of parts) {
    value += expandPart(part, variables)
    if (value.length > 8192) return '<unknown>'
  }
  return value
}

function expandPart(part, variables) {
  if (part.type === 'DoubleQuoted') return expandParts(part.parts, variables)
  if (part.type === 'SimpleExpansion') {
    const value = variables.get(part.text.slice(1))
    return value === null ? '' : value ?? part.text
  }
  if (part.type === 'CommandExpansion') return lookupProgram(part.script) ?? part.text
  if (part.type !== 'ParameterExpansion') return part.value ?? part.text
  if (part.prefix || part.index || !variables.has(part.parameter)) return part.text
  const value = variables.get(part.parameter)
  const op = part.operation
  if (value === null) return op?.operator === '-' || op?.operator === ':-' ? resolveWord(op.operand, variables) : ''
  if (!op) return value
  if (op.type === 'Default' && !op.operator.endsWith('+')) {
    if (value || !op.operator.startsWith(':')) return value
    if (op.operator === ':-') return resolveWord(op.operand, variables)
  }
  if (op.type === 'Remove' && op.operator === '%' && op.operand.text === '/') return value.replace(/\/$/u, '')
  if (op.type === 'Replace' && op.operator === '/' && /^[a-zA-Z0-9_-]+$/u.test(op.pattern.text)
      && op.replacement && !op.replacement.parts) {
    return value.replace(op.pattern.text, () => op.replacement.value)
  }
  return part.text
}

function resolveWord(word, variables, offset = 0) {
  // Single-quoted and escaped dollars are literals, even when word.value looks like a variable.
  const raw = word.text.startsWith(word.value.slice(0, offset)) ? word.text.slice(offset) : word.text
  const value = (word.parts ? expandParts(word.parts, variables) : word.value).slice(offset)
  if (raw === '~' || raw.startsWith('~/')) return (variables.get('HOME') ?? '~') + value.slice(1)
  return value
}

function launchesInExpansion(parts, variables, state) {
  return parts?.some(part => {
    if (part.type === 'DoubleQuoted') return launchesInExpansion(part.parts, variables, state)
    return part.script && !inspectList(part.script, new Map(variables), state)
  })
}

/** @param {import('unbash').Command} cmd */
function inspectCommand(cmd, variables, state) {
  // Standalone assignments persist. Prefixes only affect this command,
  // and command arguments still expand against the outer scope.
  const prefix = cmd.name && cmd.prefix.length ? new Map(variables) : variables
  for (const item of cmd.prefix) {
    if (item.type !== 'Assignment' || item.value.type !== 'Word') continue
    if (launchesInExpansion(item.value.parts, prefix, state)) return true
    prefix.set(item.name, resolveWord(item.value, variables.has(previousBuiltin) ? prefix : variables))
    if (cmd.name && item.name === 'HOME') prefix.delete(unexportedHome)
  }
  if (!cmd.name) return false
  const assignments = new Map()
  for (const item of [cmd.name, ...cmd.args]) {
    const word = item.type === 'Assignment' ? item.value : item
    if (word.type === 'Word' && launchesInExpansion(word.parts, variables, state)) return true
  }
  let executable = resolveWord(cmd.name, variables)
  let args = cmd.args
  let index = 0
  const next = () => args[index]?.type === 'Word' ? args[index].value : undefined
  const program = () => {
    const word = args[index++]
    return word?.type === 'Word' ? resolveWord(word, variables) : undefined
  }
  if (executable === 'command') {
    if (next() === '-p') index++
    if (next() === '--') index++
    if (next()?.startsWith('-')) return false
    executable = program()
  }
  if (builtins.has(executable)) variables.set(previousBuiltin, true)
  else variables.delete(previousBuiltin)
  if (executable === 'unset') {
    if (next() === '-v') index++
    if (next() === '--') index++
    else if (next()?.startsWith('-')) return false // Includes unset -f (functions).
    while (index < args.length) {
      const name = program()
      if (name && /^[A-Za-z_]\w*$/u.test(name)) variables.set(name, null)
      if (name === 'HOME') variables.set(unexportedHome, true)
    }
    return false
  }
  if (executable === 'exec') {
    while (next()?.startsWith('-')) {
      const flag = next()
      index++
      if (flag === '--') break
      if (flag === '-a') index++
      else if (/^-[cl]+$/u.test(flag)) {
        if (flag.includes('c')) assignments.set('HOME', '')
      } else return false
    }
    executable = program()
  }
  const declaration = ['export', 'declare', 'typeset', 'readonly'].includes(executable)
  let exportsVariables = executable === 'export'
  if (executable === 'declare' || executable === 'typeset') {
    while (/^-[rx]+$/u.test(next())) {
      if (next().includes('x')) exportsVariables = true
      index++
    }
  }
  const env = executable === 'env' || executable === '/usr/bin/env'
  if (env) {
    while (next()?.startsWith('-')) {
      const flag = next()
      index++
      if (flag === '--') break
      if (flag === '-i' || flag === '-') assignments.set('HOME', '')
      else if (flag === '-u') {
        if (program() === 'HOME') assignments.set('HOME', '')
      } else if (flag === '-S') {
        // Only split plain tokens. env's escape and interpolation syntax differs from Bash.
        const value = next()
        if (!value || !/^[a-zA-Z0-9_./= +:-]+$/u.test(value)) return false
        const tokens = value.trim().split(/ +/u).map(text => ({ type: 'Word', text, value: text }))
        args = [...tokens, ...args.slice(index + 1)]
        index = 0
      } else return false
    }
  }
  if (declaration || env) {
    for (const arg of args.slice(index)) {
      if (arg.type === 'Assignment' && arg.value.type === 'Word') {
        assignments.set(arg.name, resolveWord(arg.value, variables))
      } else if (arg.type === 'Word' && /^[A-Za-z_]\w*=/u.test(arg.value)) {
        const equal = arg.value.indexOf('=')
        assignments.set(arg.value.slice(0, equal), resolveWord(arg, variables, equal + 1))
      } else break
      index++
    }
  }
  if (declaration) {
    for (const [key, value] of assignments) variables.set(key, value)
    if (exportsVariables && (assignments.has('HOME') || next() === 'HOME')) variables.delete(unexportedHome)
    return false
  }
  if (env) executable = program()
  if (executable === 'nice' || executable === '/usr/bin/nice') {
    if (next() === '-n') index += 2
    executable = program()
  }
  if (!executable || !CHROME.test(executable)) return false
  const option = args[index]
  if (option?.type === 'Word' && ['--version', '--help'].includes(option.value)) return false
  const { original } = state
  const inherited = prefix.has(unexportedHome) ? '' : prefix.get('HOME') ?? original
  const effectiveHome = assignments.get('HOME') ?? inherited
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
