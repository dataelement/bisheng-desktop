/** Use the Harness's live owner, never a parent ID from a saved session or tool input. */
export function resolveWorkTask(sessions, agent) {
  const session = agent?.session
  if (!session?.id || sessions.get(session.id) !== session) return undefined
  if (session.header?.origin !== 'subagent') return (session.header?.delegationDepth ?? 0) === 0 ? session : undefined
  try {
    const root = agent.ctx?.get('subagents')?.rootOf(agent)?.session
    if (root && sessions.get(root.id) === root && (root.header?.delegationDepth ?? 0) === 0) return root
  } catch {
    // rootOf rejects detached children and disposed owners.
    return undefined
  }
}
