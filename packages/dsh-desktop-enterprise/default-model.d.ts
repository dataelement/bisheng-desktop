export declare const DEFAULT_MODEL_PATH: '/api/v1/dsh/me/default-model'
export declare const DEFAULT_MODEL_PROVIDER: 'bisheng-enterprise'

export interface DefaultModelState {
  personal: { mode: 'model' | 'last' | null; model_id: number | null; unavailable: boolean; display_name?: string; version?: number }
  tenant: { model_id: number | null; visible: boolean; display_name?: string }
  effective: { source: 'personal' | 'tenant' | 'last'; model_id: number | null }
}

export type DefaultModelRequest = ({ mode: 'model'; model_id: number } | { mode: 'last' } | { mode: null }) & { version?: number }
export declare const DEFAULT_MODEL_CONFLICT: '26130'
export declare function compareDefaultModelVersions(next: DefaultModelState | undefined, current: DefaultModelState | undefined): -1 | 0 | 1 | undefined
export declare function acceptsDefaultModel(next: DefaultModelState | undefined, current: DefaultModelState | undefined, options?: { save?: boolean; inOrder?: boolean; savedSince?: boolean }): boolean

export interface ModelSelectionLike {
  provider: string
  model: string
  reasoningEffort?: string
}

export type DefaultModelSource = 'personal' | 'tenant' | 'last' | 'tenant-fallback' | 'first'

export declare function enterpriseModelId(id: number): string
export declare function parseDefaultModelState(value: unknown): DefaultModelState | undefined
export declare function parseDefaultModelRequest(body: unknown): DefaultModelRequest | undefined
export interface DefaultModelCommand {
  connectionKey: string
  epoch?: number
  request: DefaultModelRequest
}
export declare function parseDefaultModelCommand(value: unknown): DefaultModelCommand | undefined
export declare function parseDefaultModelResponse(body: unknown):
  | { state: DefaultModelState; failure?: undefined }
  | { state?: undefined; failure: { status: number; code: string } }
export declare function resolveDefaultSelection(options: {
  state: DefaultModelState | undefined
  models: ReadonlyArray<{ id: string; reasoning?: { efforts: ReadonlyArray<{ id: string }> } }>
  last: ModelSelectionLike | undefined
  lastUsable: (selection: ModelSelectionLike) => boolean
}): { source: DefaultModelSource; selection: ModelSelectionLike } | undefined

export interface EnterpriseDefaultModelView {
  source: DefaultModelSource
  pending?: boolean
  selection?: { provider: string; model: string }
  /** The upgrade notice is due for the first new Work session after the upgrade. */
  notice?: { session: string; model: string }
  noticeDone?: true
}

export interface EnterpriseDefaultModel {
  ingest(state: unknown): void
  resolve(last: ModelSelectionLike | undefined): { source: DefaultModelSource; selection: ModelSelectionLike } | undefined
  canUseSession(sessionId?: string): boolean
  trackSchedules(tasks: Iterable<{
    status: string; record: { id: string }; target: { kind: string; sessionId?: string }
    pendingDelivery?: { targetSessionId: string }
  }>, created?: boolean): void
  admitSchedule(sessionId: string): boolean
  forgetAccountSelection(): void
  useLastModel(service: unknown): () => void
  useAgents(service: unknown): () => void
  observeSession(payload?: { agent?: unknown; source?: string }): Promise<unknown> | undefined
  observeEvent(session: unknown, event: unknown): void
  forgetSession(payload?: { agent?: unknown }): void
  adoptSessions(agents: Iterable<unknown> | undefined): Promise<unknown>
  reselected(choice: { sessionId: string; selection: ModelSelectionLike; connectionKey: string; epoch?: number }): boolean
  lastModelChanged(): void
  catalogChanged(): void
  settled(): Promise<void>
  dispose(): void
  prepareView(): Promise<void>
  view(): EnterpriseDefaultModelView | undefined
}

export declare function createEnterpriseDefaultModel(options?: {
  enterpriseOnly?: boolean
  storePath?: string
  isModelInCatalog?: (provider: string, model: string) => Promise<boolean> | boolean
  checkTimeoutMs?: number
  warn?: (reason: string, error: unknown) => void
}): EnterpriseDefaultModel
