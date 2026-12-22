import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  LlmAdapter,
  LlmError,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { BackendError, type Generator } from './backend/generator.ts'
import { IRWKVClient } from './backend/irwkv.ts'
import { LightningClient } from './backend/lightning.ts'
import { decideStep, type GenerationTrace, type HarnessConfig } from './core/agent.ts'
import type { EditMode } from './core/defaults.ts'
import { rwkvSystemHead } from './core/dsh-prompt.ts'
import { currentDateLine, type ThinkingMode } from './core/prompt.ts'
import { THINKING_SPEC } from './core/thinking.ts'
import type { RelayOptions } from './core/relay.ts'
import { buildCatalog, type ToolMode, type ToolNames, type ToolOverride } from './core/tools.ts'
import type { WorklistOptions } from './core/worklist.ts'
import { setFoldedUnreadPaths } from './folded-read-guard.ts'
import { streamAuxiliary } from './auxiliary.ts'
import { historyFromMessages } from './history.ts'
import { liveWire } from './live-wire.ts'
import type { EditMissGuard } from './edit-modes/edit-miss-guard.ts'
import { runtimeCwd } from './paths.ts'
import { RelayCardStore } from './relay-store.ts'
import { buildExcludedTools } from './session-setup.ts'
import {
  appendSessionTrace,
  argumentChanges,
  clipArguments,
  TraceLocation,
  type ArgumentChange,
  type TraceRecord,
} from './traces.ts'

/** Route model id that resolves to the first configured model. */
export const DEFAULT_MODEL_ID = 'default'

export interface ModelConfig {
  readonly id: string
  readonly name?: string
  readonly backend: 'lightning' | 'irwkv'
  readonly baseURL: string
  /** Upstream model id. */
  readonly model: string
  /** iRWKV bearer key or rwkv_lightning password. */
  readonly apiKey?: string
  /** Extra request headers, e.g. Cloudflare Access service-token headers. */
  readonly headers?: Record<string, string>
  readonly contextWindow?: number
  /** rwkv_lightning only: initial state uploaded through /v1/state/upload. */
  readonly stateId?: string
  /** rwkv_lightning only: adapter id for request-level adaptation. */
  readonly adapterId?: string
  /** Legacy (pre-94b3734) form of adapterId; only its id is read. */
  readonly adapter?: { readonly id?: string }
  /** Per-model harness overrides (e.g. thinking: auto, off, or empty). */
  readonly thinking?: ThinkingMode
  /** agent-wire-think-v2.0 history for think-sft checkpoints. */
  readonly historyEmptyThink?: boolean
}

export interface AdapterSettings {
  readonly missGuard?: EditMissGuard
  readonly models: readonly ModelConfig[]
  readonly harness: HarnessConfig
  readonly toolMode: ToolMode
  readonly toolNames: ToolNames
  readonly editMode?: EditMode
  readonly excludeTools: readonly string[]
  readonly toolOverrides?: Readonly<Record<string, ToolOverride>>
  readonly includeDeveloper: boolean
  readonly currentDate?: boolean
  readonly timeZone?: string
  readonly loopGuard: boolean
  readonly compressRequest?: boolean
  readonly traces?: TraceLocation
  readonly relay?: RelayOptions
  readonly worklist?: WorklistOptions
  readonly onFoldEvent?: (sessionId: string, fold: { readonly kind: string; readonly beforeTokens: number; readonly afterTokens: number; readonly foldedTools: number }) => void
  readonly log?: (message: string) => void
}

/**
 * Build an LlmError carrying a provider-owned code. DSH 0.3 narrowed the
 * constructor type to built-in codes and exposes `LlmError.fromFailure` for
 * arbitrary provider codes; older DSH accepts a string constructor code.
 */
function llmErrorWithCode(message: string, code: string, options?: { status?: number }): LlmError {
  const factory = (LlmError as unknown as {
    fromFailure?: (failure: { message: string; code: string; status?: number }, options?: ErrorOptions) => LlmError
  }).fromFailure
  if (typeof factory === 'function') return factory.call(LlmError, { message, code, ...options })
  return new LlmError(message, code as never, options)
}

function llmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error
  if (error instanceof BackendError) {
    return llmErrorWithCode(`rwkv: ${error.message}`, error.code, error.status === undefined ? undefined : { status: error.status })
  }
  const message = error instanceof Error ? error.message : String(error)
  return llmErrorWithCode(`rwkv: ${message || 'request failed'}`, 'PROVIDER_NETWORK_ERROR')
}

function requestFailure(error: unknown, signal?: AbortSignal): StreamChunk {
  if (!signal?.aborted && !(error instanceof Error && error.name === 'AbortError')) throw llmError(error)
  return { type: 'finish', reason: { kind: 'aborted', failure: { message: 'rwkv: request aborted', code: 'ABORTED' } } }
}

export class RwkvAdapter extends LlmAdapter {
  private readonly current: () => AdapterSettings
  private readonly clients = new Map<string, Generator>()
  private readonly relayCards = new RelayCardStore()

  constructor(settings: () => AdapterSettings) {
    super()
    this.current = settings
  }

  private get settings(): AdapterSettings {
    return this.current()
  }

  override providerInfo(provider: string) {
    return { id: provider, name: 'RWKV' }
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(this.settings.models.map(model => {
      const adapterId = model.adapterId ?? model.adapter?.id
      return {
        provider,
        id: model.id,
        name: model.name ?? model.id,
        description: `${model.backend === 'irwkv' ? 'iRWKV' : 'rwkv_lightning'} · ${model.model}${model.stateId ? ` · state ${model.stateId}` : ''}${adapterId ? ` · adapter ${adapterId}` : ''}`,
        inputModalities: ['text'] as const,
      }
    }))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const config = this.model(model)
    return Promise.resolve({
      provider,
      id: model,
      name: config.name ?? config.id,
      inputModalities: ['text'] as const,
      context: { contextWindow: config.contextWindow ?? 32768 },
      defaultMaxTokens: this.settings.harness.answerMaxTokens,
    })
  }

  private model(id: string): ModelConfig {
    const models = this.settings.models
    const config = id === DEFAULT_MODEL_ID && !models.some(model => model.id === id) ? models[0] : models.find(model => model.id === id)
    if (config === undefined) {
      throw llmErrorWithCode(`rwkv: unknown model "${id}"; configured: ${this.settings.models.map(model => model.id).join(', ') || 'none'}`, 'MODEL_NOT_FOUND')
    }
    return config
  }

  client(config: ModelConfig): Generator {
    const compressRequest = this.settings.compressRequest ?? false
    const key = JSON.stringify([config, this.settings.loopGuard, compressRequest])
    let client = this.clients.get(key)
    if (client !== undefined) return client
    const adapterId = config.adapterId ?? config.adapter?.id
    if (config.backend === 'irwkv') {
      if (config.stateId || adapterId) {
        throw llmErrorWithCode(`rwkv: model "${config.id}" sets adapter/stateId, which iRWKV does not support`, 'INVALID_MODEL_CONFIG')
      }
      client = new IRWKVClient({
        baseURL: config.baseURL,
        model: config.model,
        ...config.apiKey ? { apiKey: config.apiKey } : {},
        ...config.headers ? { headers: config.headers } : {},
        loopGuard: this.settings.loopGuard,
      })
    } else {
      client = new LightningClient({
        baseURL: config.baseURL,
        model: config.model,
        ...config.apiKey ? { password: config.apiKey } : {},
        ...config.stateId ? { stateId: config.stateId } : {},
        ...adapterId ? { adapterId } : {},
        ...config.headers ? { headers: config.headers } : {},
        loopGuard: this.settings.loopGuard,
        compressRequest,
      })
    }
    this.clients.set(key, client)
    return client
  }

  async *stream(options: GenerateOptions<string>): AsyncIterable<StreamChunk> {
    const config = this.model(options.model)
    const sessionId = options.sessionId === undefined ? undefined : String(options.sessionId)
    const location = this.settings.traces
    const writeLine = (fields: TraceRecord | Record<string, unknown>) => {
      const record = { at: new Date().toISOString(), model: config.id, purpose: options.purpose, ...fields } as TraceRecord
      appendSessionTrace(sessionId, location, record)
    }
    if (options.purpose !== undefined) {
      try {
        const { sampling, answerMaxTokens } = this.settings.harness
        yield* streamAuxiliary(options, { generator: this.client(config), sampling, answerMaxTokens, trace: writeLine })
      } catch (error) {
        yield requestFailure(error, options.signal)
      }
      return
    }
    if (options.stop !== undefined && options.stop.length > 0) {
      throw new LlmError('rwkv: custom stop sequences are not supported; the harness owns the RWKV stops', 'UNSUPPORTED_OPTION')
    }
    const sessionEnv = sessionId !== undefined
      ? (globalThis as { __RAE_SESSION_ENV__?: Map<string, { timeZone?: string; virtualEpochMs?: number }> }).__RAE_SESSION_ENV__?.get(sessionId)
      : undefined
    const effectiveEpochMs = typeof sessionEnv?.virtualEpochMs === 'number' && sessionEnv.virtualEpochMs > 0
      ? sessionEnv.virtualEpochMs
      : Date.now()
    const effectiveTimeZone = (typeof sessionEnv?.timeZone === 'string' && sessionEnv.timeZone !== '')
      ? sessionEnv.timeZone
      : this.settings.timeZone
    const harness: HarnessConfig = {
      ...this.settings.harness,
      ...config.thinking ? { thinking: config.thinking } : {},
      ...config.historyEmptyThink === undefined ? {} : { historyEmptyThink: config.historyEmptyThink },
      ...options.temperature === undefined ? {} : { sampling: { ...this.settings.harness.sampling, temperature: options.temperature } },
      ...options.maxTokens === undefined ? {} : {
        decisionMaxTokens: Math.min(this.settings.harness.decisionMaxTokens, options.maxTokens),
        answerMaxTokens: Math.min(this.settings.harness.answerMaxTokens, options.maxTokens),
      },
      ...this.settings.currentDate ? { dateLine: currentDateLine(effectiveEpochMs, effectiveTimeZone) } : {},
      ...this.settings.relay === undefined ? {} : { relay: this.settings.relay },
      ...this.settings.worklist === undefined ? {} : { worklist: this.settings.worklist },
    }
    const names = this.settings.toolNames
    const exclude = buildExcludedTools({
      excludeTools: this.settings.excludeTools,
      editMode: this.settings.editMode,
      worklist: this.settings.worklist,
    })
    const catalog = buildCatalog(options.tools ?? [], { mode: this.settings.toolMode, names, exclude, overrides: this.settings.toolOverrides, ...names === 'dsh' ? { pinnedDshText: true } : {} })
    const history = historyFromMessages(options.messages, catalog, {
      includeDeveloper: this.settings.includeDeveloper,
      names,
      dropTimeContext: this.settings.currentDate === true,
    })
    const systemHead = names === 'dsh' ? rwkvSystemHead(options.model) : undefined

    const queue: StreamChunk[] = []
    let wake: (() => void) | undefined
    const push = (chunk: StreamChunk) => {
      queue.push(chunk)
      wake?.()
    }
    let reasoningOpen = false
    let reasoningEmitted = false
    let reasoning = ''
    let textOpen = false
    let textIndex = 0
    let streamedText = ''
    let nextIndex = 0
    let attempts = 0
    const closeReasoning = () => {
      if (!reasoningOpen) return
      push({ type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } })
      reasoningOpen = false
      reasoningEmitted = true
      nextIndex = Math.max(nextIndex, 1)
    }
    const reasoningDelta = (text: string) => {
      if (textOpen) return
      if (!reasoningOpen) {
        push({ type: 'block-start', index: 0, blockType: 'reasoning' })
        reasoningOpen = true
        nextIndex = 1
      }
      reasoning += text
      push({ type: 'reasoning-delta', index: 0, text })
    }
    const textDelta = (text: string) => {
      if (text === '') return
      if (!textOpen) {
        closeReasoning()
        textIndex = nextIndex++
        push({ type: 'block-start', index: textIndex, blockType: 'text' })
        textOpen = true
      }
      streamedText += text
      push({ type: 'text-delta', index: textIndex, text })
    }
    const cwd = runtimeCwd(history)
    const missGuard = this.settings.missGuard
    const writeTrace = (trace: GenerationTrace) => writeLine({ ...trace })

    let settled = false
    const work = (async () => {
      const relayLocation = location ?? new TraceLocation()
      return decideStep({
        history,
        tools: catalog,
        config: { ...harness, loopGuard: this.settings.loopGuard },
        generator: this.client(config),
        ...systemHead ? { systemHead } : {},
        ...options.signal ? { signal: options.signal } : {},
        ...sessionId ? { sessionId } : {},
        ...cwd !== undefined ? { cwd } : {},
        ...this.settings.relay === undefined || sessionId === undefined ? {} : {
          relay: {
            cards: this.relayCards.load(relayLocation, sessionId),
            save: card => this.relayCards.append(relayLocation, sessionId, card),
          },
        },
        hooks: {
          ...sessionId && missGuard ? {
            unchangedEditMiss: args => missGuard.unchanged(sessionId, args, cwd, options.signal),
          } : {},
          ...THINKING_SPEC[harness.thinking].emitsReasoning ? { reasoning: reasoningDelta } : {},
          text: textDelta,
          attempt: () => {
            attempts++
          },
          trace: writeTrace,
          ...(sessionId !== undefined ? {
            wireStart: info => liveWire.start(sessionId, { model: config.id, ...info }),
            wireDelta: delta => liveWire.delta(sessionId, delta),
            wireEnd: info => liveWire.finish(sessionId, info),
          } : {}),
        },
      })
    })().finally(() => {
      settled = true
      wake?.()
    })
    work.catch(() => {})

    while (!settled || queue.length > 0) {
      if (queue.length === 0) {
        await new Promise<void>(resolve => {
          wake = resolve
        })
        wake = undefined
        continue
      }
      yield queue.shift()!
    }

    let step
    try {
      step = await work
    } catch (error) {
      if (reasoningOpen) yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } }
      if (textOpen) yield { type: 'block-end', index: textIndex, block: { type: 'text', text: streamedText } }
      yield requestFailure(error, options.signal)
      return
    }
    setFoldedUnreadPaths(sessionId, step.foldedUnread ?? [])
    if (sessionId !== undefined && step.foldEvent !== undefined) {
      this.settings.onFoldEvent?.(sessionId, step.foldEvent)
    }
    // Authoritative block settlement: close any optimistically opened blocks with
    // the winning attempt's verified reasoning/text so rejected attempts never
    // leak reasoning or concatenate stale preamble prose into persisted history.
    if (reasoningOpen) {
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: step.reasoning ?? '' } }
      reasoningOpen = false
      reasoningEmitted = true
      nextIndex = Math.max(nextIndex, 1)
    }
    const { decision } = step
    let handed: { args: Record<string, unknown>; changes: ArgumentChange[] } | undefined
    const emitUnstreamedReasoning = async function* (): AsyncIterable<StreamChunk> {
      if (reasoningEmitted || !step.reasoning) return
      const rIdx = nextIndex++
      yield { type: 'block-start', index: rIdx, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: rIdx, text: step.reasoning }
      yield { type: 'block-end', index: rIdx, block: { type: 'reasoning', text: step.reasoning } }
      reasoningEmitted = true
    }
    if (decision.type === 'final') {
      if (textOpen) {
        if (decision.text.startsWith(streamedText)) {
          const rest = decision.text.slice(streamedText.length)
          if (rest !== '') {
            streamedText += rest
            yield { type: 'text-delta', index: textIndex, text: rest }
          }
        }
        yield { type: 'block-end', index: textIndex, block: { type: 'text', text: decision.text } }
        textOpen = false
        yield* emitUnstreamedReasoning()
      } else {
        yield* emitUnstreamedReasoning()
        const index = nextIndex++
        yield { type: 'block-start', index, blockType: 'text' }
        yield { type: 'text-delta', index, text: decision.text }
        yield { type: 'block-end', index, block: { type: 'text', text: decision.text } }
      }
    } else {
      if (textOpen) {
        yield { type: 'block-end', index: textIndex, block: { type: 'text', text: '' } }
        textOpen = false
      }
      yield* emitUnstreamedReasoning()
      const index = nextIndex++
      const id = brandString<ToolCallId>(`call_${randomUUID().replace(/-/g, '').slice(0, 24)}`)
      const dshArgs = decision.tool.toDsh(decision.args)
      const argumentsText = JSON.stringify(dshArgs)
      handed = {
        args: clipArguments(dshArgs),
        changes: argumentChanges(decision.rawArgs, decision.args).map(change => ({
          ...change,
          ...'before' in change ? { before: clipArguments({ value: change.before }, 200).value } : {},
          ...'after' in change ? { after: clipArguments({ value: change.after }, 200).value } : {},
        })),
      }
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name: decision.tool.dshName, argumentsDelta: argumentsText }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name: decision.tool.dshName, arguments: argumentsText } }
    }
    writeLine({
      stage: 'step',
      decision: decision.type === 'tool' ? `tool ${decision.tool.dshName}` : `final ${decision.via}`,
      repairs: decision.type === 'tool' ? decision.repairs : [],
      ...handed ? { args: handed.args, changes: handed.changes } : {},
      generations: step.generations,
      attempts,
      outputRepairs: harness.outputRepairs,
      guards: harness.guards,
    })
    yield {
      type: 'usage',
      usage: {
        inputTokens: step.promptTokens,
        outputTokens: step.completionTokens,
        totalTokens: step.promptTokens + step.completionTokens,
      },
    }
    yield { type: 'finish', reason: decision.type === 'tool' ? { kind: 'tool-calls' } : { kind: 'stop' } }
  }
}
