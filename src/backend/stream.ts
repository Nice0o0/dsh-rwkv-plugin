import {
  BackendError,
  flushPending,
  feedDelta,
  LoopGuard,
  sseData,
  type CompletionPayload,
  type GenerateResult,
  type StreamState,
  type TokenLogprob,
} from './generator.ts'
import type { FinishReason } from '../core/parse.ts'

export interface StreamChunkView {
  readonly delta: string
  readonly finish?: string
  /** Stop string the server matched (iRWKV stop_reason). */
  readonly stop?: string
  readonly promptTokens?: number
  readonly completionTokens?: number
  readonly error?: string
}

export interface ReadStreamOptions {
  readonly stops: readonly string[]
  readonly maxTokens: number
  readonly loopGuard: boolean
  readonly onDelta?: (text: string) => void
  /** Ends the upstream request once a client stop or the loop guard fires. */
  readonly abort: () => void
}

function finishOf(value: string | undefined): FinishReason {
  switch (value) {
    case 'stop':
      return 'stop'
    case 'length':
      return 'length'
    case 'abort':
      return 'cancelled'
    default:
      return 'unknown'
  }
}

/** Reads an OpenAI-style SSE completion stream with client-side stops and the loop guard. */
export async function readCompletionStream(
  body: ReadableStream<Uint8Array>,
  view: (data: unknown) => StreamChunkView,
  options: ReadStreamOptions,
): Promise<GenerateResult> {
  const state: StreamState = { text: '', pending: '' }
  if (options.loopGuard) state.guard = new LoopGuard()
  let finish: FinishReason = 'unknown'
  let deltas = 0
  let promptTokens: number | undefined
  let completionTokens: number | undefined
  let serverStop: string | undefined
  const result = (reason: FinishReason): GenerateResult => {
    // rwkv_lightning may report "stop" after running into max_tokens.
    const generated = completionTokens ?? deltas
    const capped = reason !== 'cancelled' && options.maxTokens > 0 && generated >= options.maxTokens * 0.98
      && state.stop === undefined && serverStop === undefined
    return {
      text: state.text,
      finish: capped ? 'length' : reason,
      ...(state.stop ?? serverStop) === undefined ? {} : { stop: state.stop ?? serverStop },
      ...promptTokens === undefined ? {} : { promptTokens },
      completionTokens: completionTokens ?? deltas,
    }
  }
  let ended: 'stop' | 'length' | undefined
  for await (const data of sseData(body)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      throw new BackendError(`undecodable stream chunk: ${data.slice(0, 200)}`, 'PROVIDER_PROTOCOL_ERROR')
    }
    const chunk = view(parsed)
    if (chunk.error) throw new BackendError(`stream error: ${chunk.error}`, 'PROVIDER_STREAM_ERROR')
    if (chunk.promptTokens) promptTokens = chunk.promptTokens
    if (chunk.completionTokens) completionTokens = chunk.completionTokens
    if (chunk.finish) finish = finishOf(chunk.finish)
    if (chunk.stop) serverStop = chunk.stop
    if (chunk.delta === '') continue
    deltas++
    ended = feedDelta(state, chunk.delta, options.stops, options.onDelta)
    // Leave the loop first: its iterator cancels the body cleanly, while an
    // abort issued inside it would surface as this request's error.
    if (ended !== undefined) break
  }
  if (ended !== undefined) {
    options.abort()
    return result(ended)
  }
  flushPending(state, options.onDelta)
  return result(finish)
}

export interface FinishCompletionOptions {
  readonly stops: readonly string[]
  readonly maxTokens: number
  readonly loopGuard: boolean
  readonly onDelta?: (text: string) => void
}

/**
 * Keeps only the logprobs whose tokens prefix the text kept after stop
 * matching; a stop string or a loop-guard cut can drop the tail (or a partial
 * final token), and behavior logp must stay aligned with the recorded output.
 */
function alignTokenLogprobs(tokens: readonly TokenLogprob[], text: string): readonly TokenLogprob[] | undefined {
  let offset = 0
  const kept: TokenLogprob[] = []
  for (const entry of tokens) {
    const end = offset + entry.token.length
    if (end > text.length || text.slice(offset, end) !== entry.token) break
    kept.push(entry)
    offset = end
  }
  return kept.length > 0 ? kept : undefined
}

/**
 * Applies the same client-side stop matching, loop guard, and finish-reason
 * normalization to a non-streaming completion that `readCompletionStream`
 * applies to the SSE deltas, so the logprob-recording path cannot change the
 * decoded text or the stop semantics of a step.
 */
export function finishCompletion(payload: CompletionPayload, options: FinishCompletionOptions): GenerateResult {
  const state: StreamState = { text: '', pending: '' }
  if (options.loopGuard) state.guard = new LoopGuard()
  const ended = feedDelta(state, payload.text, options.stops, options.onDelta)
  let finish: FinishReason = finishOf(payload.finish)
  if (ended === 'stop') finish = 'stop'
  else if (ended === 'length') finish = 'length'
  else flushPending(state, options.onDelta)
  const stop = state.stop ?? payload.stop
  const completionTokens = payload.completionTokens
    ?? (payload.tokenLogprobs === undefined ? undefined : payload.tokenLogprobs.length)
  const capped = ended === undefined
    && finish !== 'cancelled'
    && options.maxTokens > 0
    && completionTokens !== undefined
    && completionTokens >= options.maxTokens * 0.98
    && stop === undefined
  const tokenLogprobs = payload.tokenLogprobs === undefined
    ? undefined
    : alignTokenLogprobs(payload.tokenLogprobs, state.text)
  return {
    text: state.text,
    finish: capped ? 'length' : finish,
    ...stop === undefined ? {} : { stop },
    ...payload.promptTokens === undefined ? {} : { promptTokens: payload.promptTokens },
    ...completionTokens === undefined ? {} : { completionTokens },
    ...tokenLogprobs === undefined ? {} : { tokenLogprobs },
  }
}
