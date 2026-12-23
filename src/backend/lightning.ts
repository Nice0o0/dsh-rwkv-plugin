// rwkv_lightning CUDA raw continuation: POST /v1/batch/completions with
// `contents`, integer stop_tokens, optional uploaded state_id or adapter_id.
// Ported from RWKV-Agent internal/continuation/rwkvlightning.

import { openAsBlob } from 'node:fs'
import { basename } from 'node:path'
import { gzipSync } from 'node:zlib'
import { COMPRESS_REQUEST_MIN_BYTES, DEFAULT_COMPRESS_REQUEST } from '../core/defaults.ts'
import {
  BackendError,
  readCompletionPayload,
  responseError,
  v1Root,
  type GenerateRequest,
  type GenerateResult,
  type Generator,
} from './generator.ts'
import { finishCompletion, readCompletionStream } from './stream.ts'

/** rwkv_lightning_cuda rejects state uploads over 512 MiB. */
export const MAX_STATE_UPLOAD_BYTES = 512 << 20
/**
 * The server's request-body cap is the state limit plus 1 MiB of form overhead,
 * and adapter registration goes through the same cap. Cloudflare-fronted
 * endpoints stop at 100 MB earlier; their 413 is explained in registeredAdapter.
 */
export const MAX_ADAPTER_UPLOAD_BYTES = MAX_STATE_UPLOAD_BYTES

export interface LightningConfig {
  readonly baseURL: string
  readonly model: string
  readonly password?: string
  readonly adapterId?: string
  readonly stateId?: string
  /** EOS only: 24281 (bare "User") also cuts "User(...)" inside thinking and code. */
  readonly stopTokens?: readonly number[]
  readonly headers?: Readonly<Record<string, string>>
  readonly loopGuard?: boolean
  /** Compress `/v1/batch/completions` JSON bodies >= 4 KB with gzip level 1 (default false). */
  readonly compressRequest?: boolean
}

export interface AdapterInfo {
  readonly id: string
  readonly version?: string
  readonly manifest?: Record<string, unknown>
}

/** One entry of `GET /v1/state/list` (and the upload response). */
export interface StateInfo {
  readonly state_id: string
  readonly filename?: string
  readonly original_filename?: string
  readonly size_bytes?: number
  readonly layers?: number
  readonly heads?: number
  readonly head_size?: number
  readonly created_ms?: number
  readonly uploaded_at?: string
}

export class LightningClient implements Generator {
  private readonly config: LightningConfig
  private readonly root: string

  constructor(config: LightningConfig) {
    this.config = config
    this.root = v1Root(config.baseURL)
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    // Ask for uncompressed JSON so rwkv_router gateways do not trip over gzipped backend adapter lists.
    const merged = { ...this.config.headers, ...extra }
    const hasAcceptEncoding = Object.keys(merged).some(key => key.toLowerCase() === 'accept-encoding')
    return hasAcceptEncoding ? merged : { 'accept-encoding': 'identity', ...merged }
  }

  async generate(request: GenerateRequest, onDelta?: (text: string) => void): Promise<GenerateResult> {
    const controller = new AbortController()
    const signal = request.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal
    const logprobs = request.logprobs === true
    const base = {
      model: this.config.model,
      contents: [request.prompt],
      max_tokens: request.maxTokens,
      stop_tokens: this.config.stopTokens ?? [0],
      temperature: request.sampling.temperature,
      top_k: request.sampling.topK,
      top_p: request.sampling.topP,
      alpha_presence: request.sampling.presencePenalty,
      alpha_frequency: request.sampling.frequencyPenalty,
      alpha_decay: request.sampling.penaltyDecay,
    }
    // Tokens are only sampled once in the non-streaming response, so that is
    // the only path that can return per-token logprobs; the streaming request
    // stays byte-identical when recording is off.
    const body = logprobs
      ? { ...base, stream: false, logprobs: true }
      : { ...base, stream: true, chunk_size: 1 }
    const stateId = request.mount !== undefined ? request.mount.stateId : this.config.stateId
    const adapterId = request.mount !== undefined ? request.mount.adapterId : this.config.adapterId
    const adapterScale = adapterId ? request.mount?.adapterScale : undefined
    const adapterVersion = adapterId ? request.mount?.adapterVersion : undefined
    const payload = JSON.stringify({
      ...body,
      ...stateId ? { state_id: stateId } : {},
      ...adapterId ? { adapter_id: adapterId } : {},
      ...adapterScale !== undefined ? { adapter_scale: adapterScale } : {},
      ...adapterVersion ? { adapter_version: adapterVersion } : {},
      ...this.config.password ? { password: this.config.password } : {},
    })
    const rawBytes = Buffer.from(payload, 'utf8')
    const shouldCompress = (this.config.compressRequest ?? DEFAULT_COMPRESS_REQUEST) && rawBytes.byteLength >= COMPRESS_REQUEST_MIN_BYTES
    const requestBody = shouldCompress ? new Uint8Array(gzipSync(rawBytes, { level: 1 })) : payload
    const response = await fetch(`${this.root}/batch/completions`, {
      method: 'POST',
      headers: this.headers({
        'content-type': 'application/json',
        ...shouldCompress ? { 'content-encoding': 'gzip' } : {},
        ...request.sessionId ? { 'x-rwkv-session-id': request.sessionId } : {},
      }),
      body: requestBody,
      signal,
    })
    if (!response.ok) throw await responseError(response, this.config.password)
    try {
      if (logprobs) {
        let completion: unknown
        try {
          completion = await response.json()
        } catch {
          throw new BackendError('non-streaming completion response is not JSON', 'PROVIDER_PROTOCOL_ERROR')
        }
        return finishCompletion(readCompletionPayload(completion), {
          stops: request.stops,
          maxTokens: request.maxTokens,
          loopGuard: this.config.loopGuard ?? true,
          ...onDelta ? { onDelta } : {},
        })
      }
      if (response.body === null) throw new BackendError('streaming response has no body', 'PROVIDER_PROTOCOL_ERROR')
      return await readCompletionStream(response.body, data => {
        const chunk = data as {
          choices?: { index?: number; delta?: { content?: string }; finish_reason?: string }[]
          usage?: { prompt_tokens?: number; completion_tokens?: number }
          error?: unknown
        }
        const choice = chunk.choices?.find(item => (item.index ?? 0) === 0)
        return {
          delta: choice?.delta?.content ?? '',
          ...choice?.finish_reason ? { finish: choice.finish_reason } : {},
          ...chunk.usage?.prompt_tokens ? { promptTokens: chunk.usage.prompt_tokens } : {},
          ...chunk.error ? { error: JSON.stringify(chunk.error) } : {},
        }
      }, {
        stops: request.stops,
        maxTokens: request.maxTokens,
        loopGuard: this.config.loopGuard ?? true,
        ...onDelta ? { onDelta } : {},
        abort: () => controller.abort(),
      })
    } catch (error) {
      if (request.signal?.aborted) return { text: '', finish: 'cancelled' }
      throw error
    }
  }

  /** Initial states uploaded to the server (`GET /v1/state/list`), newest first. */
  async listStates(): Promise<StateInfo[]> {
    const response = await fetch(`${this.root}/state/list`, { headers: this.headers(this.auth()) })
    if (response.status === 404 || response.status === 405) {
      throw new BackendError(`deployment has no /v1/state/list route (HTTP ${response.status})`, 'STATES_UNSUPPORTED', response.status)
    }
    if (!response.ok) throw await responseError(response, this.config.password)
    const body = await response.json() as { data?: StateInfo[] }
    return body.data ?? []
  }

  /** Uploads a local state file (`.pth`). Returns the server's entry; its `state_id` is the file stem plus a UUID. */
  async uploadState(file: string): Promise<StateInfo> {
    return this.uploadStateBlob(await openAsBlob(file), basename(file))
  }

  /** Uploads state bytes already in memory (the settings page sends the browser's file through the Host). */
  async uploadStateBlob(blob: Blob, fileName: string): Promise<StateInfo> {
    if (blob.size > MAX_STATE_UPLOAD_BYTES) {
      throw new BackendError(`state file is ${blob.size >> 20} MB, over the server's ${MAX_STATE_UPLOAD_BYTES >> 20} MB upload limit`, 'PAYLOAD_TOO_LARGE')
    }
    const form = new FormData()
    form.set('file', blob, fileName)
    const response = await fetch(`${this.root}/state/upload`, { method: 'POST', headers: this.headers(this.auth()), body: form })
    if (response.status === 404 || response.status === 405) {
      throw new BackendError(`deployment has no /v1/state/upload route (HTTP ${response.status})`, 'STATES_UNSUPPORTED', response.status)
    }
    if (!response.ok) throw await responseError(response, this.config.password)
    const body = await response.json() as StateInfo
    if (!body.state_id) throw new BackendError('upload response has no state_id', 'PROVIDER_PROTOCOL_ERROR')
    return body
  }

  async deleteState(stateId: string): Promise<void> {
    const response = await fetch(`${this.root}/state/delete`, {
      method: 'DELETE',
      headers: this.headers({ 'content-type': 'application/json', ...this.auth() }),
      body: JSON.stringify({ state_id: stateId }),
    })
    if (!response.ok) throw await responseError(response, this.config.password)
  }

  async listAdapters(): Promise<AdapterInfo[]> {
    const response = await fetch(`${this.root}/adapters`, { headers: this.headers(this.auth()) })
    if (response.status === 404 || response.status === 405) {
      throw new BackendError(`deployment has no /v1/adapters route (HTTP ${response.status})`, 'ADAPTERS_UNSUPPORTED', response.status)
    }
    if (!response.ok) throw await responseError(response, this.config.password)
    const body = await response.json() as { data?: AdapterInfo[] }
    return body.data ?? []
  }

  /** Uploads adapter bytes already in memory (the settings page sends the browser's file through the Host). */
  async uploadAdapterBlob(adapterId: string, blob: Blob, fileName: string): Promise<string> {
    if (blob.size > MAX_ADAPTER_UPLOAD_BYTES) {
      throw new BackendError(
        `adapter file is ${blob.size >> 20} MB, over the server's ${MAX_ADAPTER_UPLOAD_BYTES >> 20} MB request limit; upload adapter-final.pth, not a full training checkpoint`,
        'PAYLOAD_TOO_LARGE',
        413,
      )
    }
    const form = new FormData()
    form.set('adapter_id', adapterId)
    form.set('file', blob, fileName)
    const response = await fetch(`${this.root}/adapters`, { method: 'POST', headers: this.headers(this.auth()), body: form })
    return this.registeredAdapter(response)
  }

  async deleteAdapter(adapterId: string, version?: string): Promise<void> {
    const response = await fetch(`${this.root}/adapters`, {
      method: 'DELETE',
      headers: this.headers({ 'content-type': 'application/json', ...this.auth() }),
      body: JSON.stringify({ adapter_id: adapterId, ...version ? { adapter_version: version } : {} }),
    })
    if (!response.ok) throw await responseError(response, this.config.password)
  }

  private async registeredAdapter(response: Response): Promise<string> {
    if (response.status === 404 || response.status === 405) {
      throw new BackendError(`deployment has no /v1/adapters route (HTTP ${response.status})`, 'ADAPTERS_UNSUPPORTED', response.status)
    }
    if (response.status === 413) {
      throw new BackendError(
        'HTTP 413: request body too large; Cloudflare-fronted endpoints cap uploads at 100 MB, so register adapters larger than that through the server address directly',
        'PAYLOAD_TOO_LARGE',
        413,
      )
    }
    if (!response.ok) throw await responseError(response, this.config.password)
    const body = await response.json() as { version?: string }
    if (!body.version) throw new BackendError('register response has no version', 'PROVIDER_PROTOCOL_ERROR')
    return body.version
  }

  /** The password as a bearer token, for routes that take no JSON body (multipart upload, list). */
  private auth(): Record<string, string> {
    return this.config.password ? { authorization: `Bearer ${this.config.password}` } : {}
  }
}
