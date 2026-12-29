import { LlmAdapter, type GenerateOptions, type LlmModelInfo, type LlmProviderInfo, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { EnterpriseModel } from './contract.js'

export type EnterpriseAdapterModel = Pick<EnterpriseModel, 'id' | 'display_name' | 'reasoning' | 'context_window' | 'max_tokens' | 'input_modalities' | 'capabilities'>
/** First event measures the first yielded adapter chunk, not time to first token. */
export interface EnterpriseModelDiagnostic {
  event: 'model_start' | 'model_response_headers' | 'model_first_event' | 'model_finished' | 'model_failed' | 'model_cancelled'
  operationId: string
  protocol: 'chat_completions' | 'responses'
  durationMs: number
  model?: string
  sessionId?: string
  purpose?: 'chat' | 'compaction' | 'session-title'
  status?: number
  requestId?: string
  diagnosticRequestId?: string
  networkCategory?: 'TRANSPORT' | 'TIMEOUT'
  traceId?: string
  code?: string
  phase: 'preparation' | 'response_headers' | 'stream_read'
  networkCode?: 'ECONNRESET' | 'ECONNREFUSED' | 'EPIPE' | 'ENOTFOUND' | 'EAI_AGAIN' | 'ETIMEDOUT' | 'ENETUNREACH' | 'EHOSTUNREACH' | 'ECONNABORTED' | 'ERR_TLS_CERT_ALTNAME_INVALID' | 'CERT_HAS_EXPIRED' | 'DEPTH_ZERO_SELF_SIGNED_CERT' | 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' | 'SELF_SIGNED_CERT_IN_CHAIN' | 'UND_ERR_SOCKET' | 'UND_ERR_CONNECT_TIMEOUT' | 'UND_ERR_HEADERS_TIMEOUT' | 'UND_ERR_BODY_TIMEOUT'
}
export interface EnterpriseAdapterOptions {
  models(): readonly EnterpriseAdapterModel[]
  providerName?(): string
  connectionKey?(sessionId?: string): string | undefined
  request(body: Record<string, unknown>, signal?: AbortSignal, headers?: Record<string, string>, connectionKey?: string): Promise<Response>
  requestResponses?(body: Record<string, unknown>, signal: AbortSignal, headers: Record<string, string>, connectionKey: string): Promise<Response>
  readImage?(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<{ data: Uint8Array; mediaType: string } | undefined>
  onComplete?(model: string): void | Promise<void>
  onReplayDegrade?(reason: 'version' | 'account' | 'model' | 'content'): void
}

export declare const ALLOWED_ATTRIBUTION_HEADERS: readonly string[]
export declare function pickAttributionHeaders(headers?: Record<string, string>): Record<string, string>
export declare function serializeEnterpriseRequest(options: Omit<GenerateOptions, 'provider'> & { provider?: string }, model: EnterpriseAdapterModel, images?: ReadonlyMap<string, { url: string }>): Record<string, unknown>
export declare function parseSseEvents(body: ReadableStream<Uint8Array> | null, signal?: AbortSignal, limits?: { event: number; total: number }, requestId?: string): AsyncGenerator<{ event: string; data: string }>
export interface EnterpriseModelFailureContext {
  operationId: string
  traceId: string
  requestId?: string
  phase: EnterpriseModelDiagnostic['phase']
  transportActive: boolean
}
export declare function recordModelResponse(response: Response, diagnostic?: (event: 'model_response_headers', fields: Pick<EnterpriseModelDiagnostic, 'status' | 'requestId' | 'traceId'>) => void, context?: EnterpriseModelFailureContext): void
export declare function responseFailure(response: Response): Promise<Error>
export declare function projectEnterpriseMessagesForTextModel(messages: GenerateOptions['messages']): GenerateOptions['messages']
export declare class EnterpriseLlmAdapter extends LlmAdapter {
  constructor(options: EnterpriseAdapterOptions)
  providerInfo(provider: string): LlmProviderInfo
  listModels(provider: string): Promise<readonly LlmModelInfo[]>
  resolveModel(provider: string, id: string): Promise<LlmResolvedModelInfo>
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}
