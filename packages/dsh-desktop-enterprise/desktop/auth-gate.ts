export interface AuthGateRefreshResult {
  connected: boolean
  phase: string
  loginAttempt?: number
}

export type AuthGateState = 'locked' | 'checking' | 'open'

/** A restored local session is not proof that the server still accepts it. */
export class AuthGate {
  private state: AuthGateState = 'locked'
  private generation = 0
  private disposed = false
  private readonly listeners = new Set<(state: AuthGateState) => void>()

  constructor(private readonly refresh: () => Promise<AuthGateRefreshResult>) {}

  snapshot(): AuthGateState {
    return this.state
  }

  subscribe(listener: (state: AuthGateState) => void): () => void {
    if (!this.disposed) this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async retry(): Promise<AuthGateState> {
    if (this.disposed) return this.state
    const generation = ++this.generation
    this.setState('checking')
    try {
      const result = await this.refresh()
      if (!this.disposed && generation === this.generation) {
        this.setState(result.connected === true && result.phase === 'connected' ? 'open' : 'locked')
      }
    } catch {
      if (!this.disposed && generation === this.generation) this.setState('locked')
    }
    return this.state
  }

  lock(): void {
    if (this.disposed) return
    ++this.generation
    this.setState('locked')
  }

  dispose(): void {
    if (this.disposed) return
    ++this.generation
    this.disposed = true
    this.state = 'locked'
    this.listeners.clear()
  }

  private setState(state: AuthGateState): void {
    if (this.state === state) return
    this.state = state
    for (const listener of this.listeners) listener(state)
  }
}
