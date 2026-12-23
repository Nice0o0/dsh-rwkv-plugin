// Shared continuation contract for the RWKV backends, ported from RWKV-Agent
// internal/continuation (continuation.go, loopguard.go, httputil).

import { AGENT_FAST_SAMPLING, type SamplingDefaults } from '../core/defaults.ts'
import type { FinishReason } from '../core/parse.ts'

export type Sampling = SamplingDefaults

/** agent-fast: default RWKV-7 G1 multi-step agent sampling preset. */
export const AGENT_FAST: Sampling = AGENT_FAST_SAMPLING

/**
 * Per-request rwkv_lightning / RWKV-Infer4CUDA mount override. When present on
 * `GenerateRequest`, replaces the model's static `stateId`/`adapterId` for that
 * single request; an empty object `{}` forces a bare-base generation.
 */
export interface Mount {
  readonly stateId?: string
  readonly adapterId?: string
  /** Absolute effective scale; server manifest default applies when omitted. */
  readonly adapterScale?: number
  /** Pinned adapter content version; newest registered applies when omitted. */
  readonly adapterVersion?: string
}

export interface GenerateRequest {
  readonly prompt: string
  readonly maxTokens: number
  /** Decoded-text stops, matched on the client. */
  readonly stops: readonly string[]
  readonly sampling: Sampling
  readonly signal?: AbortSignal
  /** Sticks a multi-card gateway to one card so the prefix cache hits across steps. */
  readonly sessionId?: string
  /**
   * Ask the server for the sampled token logprobs. The backends then use the
   * non-streaming completion path (logprobs are only defined there) and return
   * them in `GenerateResult.tokenLogprobs`.
   */
  readonly logprobs?: boolean
  /**
   * Per-request state/adapter mount override for rwkv_lightning / RWKV-Infer4CUDA.
   * Omitted keeps the model config's static mount; `{}` forces the bare base model.
   */
  readonly mount?: Mount
}

/** One generated token with its sampling logprob (behavior policy logp for IS/RL). */
export interface TokenLogprob {
  readonly token: string
  readonly logprob: number
  readonly tokenId?: number
}

export interface GenerateResult {
  readonly text: string
  readonly finish: FinishReason
  /** The client stop string that ended the generation, consumed from text. */
  readonly stop?: string
  readonly promptTokens?: number
  readonly completionTokens?: number
  /** Only set when the request asked for `logprobs` and the server returned them. */
  readonly tokenLogprobs?: readonly TokenLogprob[]
}

export interface Generator {
  generate(request: GenerateRequest, onDelta?: (text: string) => void): Promise<GenerateResult>
}

export class BackendError extends Error {
  readonly code: string
  readonly status?: number

  constructor(message: string, code: string, status?: number) {
    super(message)
    this.name = 'BackendError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

/**
 * Splits pending text at the earliest stop. Without a stop, the longest tail
 * that could still begin a stop is held back so a stop split across chunks is
 * never emitted.
 */
export function splitAtStop(pending: string, stops: readonly string[]): { safe: string; tail: string; stop?: string } {
  let best = -1
  let bestStop = ''
  for (const stop of stops) {
    if (stop === '') continue
    const index = pending.indexOf(stop)
    if (index >= 0 && (best < 0 || index < best)) {
      best = index
      bestStop = stop
    }
  }
  if (best >= 0) return { safe: pending.slice(0, best), tail: '', stop: bestStop }
  let hold = 0
  for (const stop of stops) {
    for (let length = Math.min(stop.length - 1, pending.length); length > hold; length--) {
      if (pending.endsWith(stop.slice(0, length))) {
        hold = length
        break
      }
    }
  }
  return { safe: pending.slice(0, pending.length - hold), tail: pending.slice(pending.length - hold) }
}

const GRAM = 24
const WINDOW = 768
const FRESH_PERMILLE = 50

/**
 * Streaming repetition detector calibrated on 7000+ RWKV outputs with no false
 * positive: over the last 768 24-char windows, fewer than 5% seen for the
 * first time means the model is looping.
 */
export class LoopGuard {
  private readonly seen = new Set<string>()
  private readonly fresh: boolean[] = new Array<boolean>(WINDOW).fill(false)
  private runes: string[] = []
  private grams = 0
  private next = 0
  private freshCount = 0
  tripped = false

  write(text: string): boolean {
    if (this.tripped) return true
    for (const char of text) {
      this.runes.push(char)
      if (this.runes.length > GRAM * 4) this.runes = this.runes.slice(-GRAM)
      if (this.runes.length < GRAM) continue
      const gram = this.runes.slice(-GRAM).join('')
      const isNew = !this.seen.has(gram)
      if (isNew) this.seen.add(gram)
      if (this.grams >= WINDOW && this.fresh[this.next]) this.freshCount--
      this.fresh[this.next] = isNew
      if (isNew) this.freshCount++
      this.next = (this.next + 1) % WINDOW
      this.grams++
      if (this.grams >= WINDOW && this.freshCount * 1000 < WINDOW * FRESH_PERMILLE) {
        this.tripped = true
        return true
      }
    }
    return false
  }
}

/** Yields the data payloads of an SSE body until [DONE]. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })
    let newline: number
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      if (data !== '') yield data
    }
  }
  const last = buffer.trim()
  if (last.startsWith('data:') && last.slice(5).trim() !== '[DONE]') yield last.slice(5).trim()
}

export interface StreamState {
  text: string
  pending: string
  stop?: string
  guard?: LoopGuard
}

/**
 * Feeds one decoded delta through client stops and the loop guard. Returns
 * 'stop' or 'length' when the generation must end now.
 */
export function feedDelta(
  state: StreamState,
  delta: string,
  stops: readonly string[],
  onDelta?: (text: string) => void,
): 'stop' | 'length' | undefined {
  state.pending += delta
  const { safe, tail, stop } = splitAtStop(state.pending, stops)
  state.pending = tail
  if (safe !== '') {
    state.text += safe
    onDelta?.(safe)
  }
  if (stop !== undefined) {
    state.stop = stop
    return 'stop'
  }
  if (state.guard?.write(safe)) return 'length'
  return undefined
}

export function flushPending(state: StreamState, onDelta?: (text: string) => void): void {
  if (state.pending !== '') {
    state.text += state.pending
    onDelta?.(state.pending)
    state.pending = ''
  }
}

export async function responseError(response: Response, secret?: string): Promise<BackendError> {
  let body = ''
  try {
    body = (await response.text()).slice(0, 500)
  } catch {
    // The status alone still identifies the failure.
  }
  if (secret) body = body.split(secret).join('[REDACTED]')
  const code = response.status === 413 ? 'PAYLOAD_TOO_LARGE' : response.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_HTTP_ERROR'
  return new BackendError(`HTTP ${response.status}: ${body || response.statusText}`, code, response.status)
}

/** Non-streaming completion body normalized across the chat and legacy completion shapes. */
export interface CompletionPayload {
  readonly text: string
  readonly finish?: string
  readonly stop?: string
  readonly promptTokens?: number
  readonly completionTokens?: number
  readonly tokenLogprobs?: readonly TokenLogprob[]
}

interface CompletionChoice {
  index?: number
  text?: unknown
  finish_reason?: unknown
  stop_reason?: unknown
  message?: { content?: unknown }
  delta?: { content?: unknown }
  logprobs?: {
    content?: unknown
    tokens?: unknown
    token_logprobs?: unknown
    token_ids?: unknown
  } | null
}

function choiceText(choice: CompletionChoice): string {
  const content = choice.message?.content ?? choice.text ?? choice.delta?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => (part as { text?: unknown } | null)?.text).filter((text): text is string => typeof text === 'string').join('')
  }
  return ''
}

function choiceTokenLogprobs(choice: CompletionChoice): TokenLogprob[] | undefined {
  const logprobs = choice.logprobs
  if (logprobs === undefined || logprobs === null) return undefined
  const tokens: TokenLogprob[] = []
  if (Array.isArray(logprobs.content)) {
    for (const entry of logprobs.content as ({ token?: unknown; logprob?: unknown; token_id?: unknown; tokenId?: unknown } | null)[]) {
      if (typeof entry?.token !== 'string' || typeof entry.logprob !== 'number') continue
      const tokenId = typeof entry.token_id === 'number' ? entry.token_id : typeof entry.tokenId === 'number' ? entry.tokenId : undefined
      tokens.push({ token: entry.token, logprob: entry.logprob, ...tokenId === undefined ? {} : { tokenId } })
    }
  } else if (Array.isArray(logprobs.tokens) && Array.isArray(logprobs.token_logprobs)) {
    // Legacy completions shape: parallel `tokens` / `token_logprobs` / `token_ids`.
    const ids = Array.isArray(logprobs.token_ids) ? logprobs.token_ids : []
    for (let index = 0; index < logprobs.tokens.length; index++) {
      const token = logprobs.tokens[index]
      const logprob = logprobs.token_logprobs[index]
      if (typeof token !== 'string' || typeof logprob !== 'number') continue
      const id = ids[index]
      tokens.push({ token, logprob, ...typeof id === 'number' ? { tokenId: id } : {} })
    }
  }
  return tokens.length > 0 ? tokens : undefined
}

/**
 * Reads an OpenAI-style non-streaming completion (`/v1/batch/completions` with
 * `stream: false` or `/v1/completions`), including the per-token logprobs the
 * logprob-recording mode asks for.
 */
export function readCompletionPayload(payload: unknown): CompletionPayload {
  const body = (payload ?? {}) as {
    choices?: CompletionChoice[]
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } | null
    error?: unknown
    object?: unknown
    message?: unknown
  }
  if (body.error !== undefined || body.object === 'error') {
    const message = typeof body.message === 'string' ? body.message : JSON.stringify(body.error ?? body)
    throw new BackendError(`completion error: ${message}`, 'PROVIDER_PROTOCOL_ERROR')
  }
  const choices = Array.isArray(body.choices) ? body.choices : []
  const choice = choices.find(item => (item?.index ?? 0) === 0) ?? choices[0]
  const tokenLogprobs = choice === undefined ? undefined : choiceTokenLogprobs(choice)
  return {
    text: choice === undefined ? '' : choiceText(choice),
    ...typeof choice?.finish_reason === 'string' ? { finish: choice.finish_reason } : {},
    ...typeof choice?.stop_reason === 'string' ? { stop: choice.stop_reason } : {},
    ...typeof body.usage?.prompt_tokens === 'number' ? { promptTokens: body.usage.prompt_tokens } : {},
    ...typeof body.usage?.completion_tokens === 'number' ? { completionTokens: body.usage.completion_tokens } : {},
    ...tokenLogprobs === undefined ? {} : { tokenLogprobs },
  }
}

/** Normalizes a configured base URL to its /v1 root. */
export function v1Root(baseURL: string): string {
  const url = new URL(baseURL.trim())
  let path = url.pathname.replace(/\/+$/, '')
  for (const suffix of ['/batch/completions', '/chat/completions', '/completions', '/models']) {
    if (path.endsWith(suffix)) {
      path = path.slice(0, -suffix.length)
      break
    }
  }
  if (!path.endsWith('/v1')) path += '/v1'
  url.pathname = path
  url.search = ''
  return url.toString().replace(/\/+$/, '')
}

/**
 * Model ids the server lists (`GET /v1/models`; OpenAI shape). rwkv_lightning
 * does not check the password there; iRWKV takes the bearer key.
 */
export async function listModels(baseURL: string, options: { apiKey?: string; headers?: Readonly<Record<string, string>> } = {}): Promise<string[]> {
  const response = await fetch(`${v1Root(baseURL)}/models`, {
    headers: { ...options.headers, ...options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {} },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw await responseError(response, options.apiKey)
  const body = await response.json() as { data?: { id?: unknown; status?: unknown }[]; loaded?: unknown }
  const ids = (body.data ?? []).flatMap(item => typeof item.id === 'string' ? [item.id] : [])
  // Dynamic-loading servers mark the resident model; list it first.
  const loaded = typeof body.loaded === 'string' ? body.loaded : undefined
  return loaded && ids.includes(loaded) ? [loaded, ...ids.filter(id => id !== loaded)] : ids
}
