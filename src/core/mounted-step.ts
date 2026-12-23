// One DSH request with dynamic mounting: route the capability, mount it per
// request, then run the task on the mounted model with the original prompt.
//
// Pure module: no DSH runtime, testable against a mock Generator.

import { decideStep, type GenerationTrace, type HarnessConfig, type StepHooks, type StepInput, type StepResult } from './agent.ts'
import { resolveCatalog, type CapabilityCard, type ResolvedCard, type ServerInventory } from './cards.ts'
import { applyRouteResult, DEFAULT_ROUTE_POLICY, dispatchRoute, recordKeptMessage, type RoutePolicy, type SessionMountState } from './dispatch.ts'
import type { DirectiveMount } from './directives.ts'
import { routeOrDecline, type RouteDecision } from './router.ts'
import type { Generator, Mount } from '../backend/generator.ts'
import type { HistoryItem } from './policy.ts'
import type { WireTool } from './tools.ts'

/** Where a mounted capability came from, for the trace. */
export interface MountTrace {
  readonly cardId: string
  readonly trigger: string
  readonly reason: string
  readonly via: RouteDecision['via']
  readonly stateId?: string
  readonly adapterId?: string
  readonly adapterScale?: number
  readonly repairs: readonly string[]
  readonly generations: number
  readonly promptTokens: number
  readonly completionTokens: number
}

export interface MountedStepInput {
  readonly history: readonly HistoryItem[]
  /** Task text the router sees; the last user message, verbatim. */
  readonly task: string
  readonly tools: readonly WireTool[]
  readonly config: HarnessConfig
  readonly generator: Generator
  readonly cards: readonly CapabilityCard[]
  readonly inventory: ServerInventory
  readonly sessionState: SessionMountState
  readonly policy?: RoutePolicy
  readonly signal?: AbortSignal
  readonly sessionId?: string
  readonly cwd?: string
  readonly hooks?: StepHooks
  readonly systemHead?: string
  readonly onRouteTrace?: (trace: GenerationTrace) => void
  readonly onMountDecided?: (mount: MountTrace) => void
  readonly relay?: StepInput['relay']
  /** One-shot directive parsed from the user's message (`@mount:`, `@state:`, ...). */
  readonly directive?: DirectiveMount
  /** Optional mount used during the routing generation itself. */
  readonly routerMount?: Mount
  /**
   * True when this request is a subsequent tool-loop step within the same user
   * turn (not a new user message). When omitted, inferred from `history`.
   */
  readonly isToolContinuation?: boolean
}

export interface MountedStepResult extends StepResult {
  readonly mount: MountTrace
  readonly sessionState: SessionMountState
}

function availableIds(resolved: readonly ResolvedCard[]): string[] {
  return resolved.filter(entry => entry.status.kind === 'ready').map(entry => entry.card.id)
}

function mountOf(card: CapabilityCard): Mount {
  return {
    ...card.mount.stateId === undefined ? {} : { stateId: card.mount.stateId },
    ...card.mount.adapterId === undefined ? {} : { adapterId: card.mount.adapterId },
    ...card.mount.adapterScale === undefined ? {} : { adapterScale: card.mount.adapterScale },
    ...card.mount.adapterVersion === undefined ? {} : { adapterVersion: card.mount.adapterVersion },
  }
}

/** Forces one mount onto every generation made through `inner`. */
export function withMount(inner: Generator, mount: Mount): Generator {
  return {
    generate: (request, onDelta) => inner.generate({ ...request, mount }, onDelta),
  }
}

function isEmptyMount(mount: Mount): boolean {
  return Object.keys(mount).length === 0
}

const DSH_CONTEXT_PREFIX = /^(?:Current time:|Runtime context:|\[Notice\]|Notice:)/i

/**
 * True when `history` already has an assistant/tool step after the last actual
 * user message — i.e., DSH is continuing a multi-step tool loop within the same
 * user turn rather than starting a new user message.
 */
export function isToolContinuation(history: readonly HistoryItem[]): boolean {
  let lastUser = -1
  for (let index = history.length - 1; index >= 0; index--) {
    const item = history[index]!
    if (item.kind !== 'user') continue
    const trimmed = item.text.trim()
    if (trimmed === '' || DSH_CONTEXT_PREFIX.test(trimmed)) continue
    lastUser = index
    break
  }
  if (lastUser < 0) return false
  for (let index = lastUser + 1; index < history.length; index++) {
    const kind = history[index]!.kind
    if (kind === 'assistant' || kind === 'call' || kind === 'result') return true
  }
  return false
}

function cardUnavailableReason(entry: ResolvedCard | undefined, cardId: string): string {
  if (entry === undefined) return `能力卡 "${cardId}" 不存在，本次走裸基模`
  switch (entry.status.kind) {
    case 'disabled':
      return `能力卡 "${cardId}" 已在目录中禁用，本次走裸基模`
    case 'empty':
      return `能力卡 "${cardId}" 未配置任何 state/adapter，本次走裸基模`
    case 'missing':
      return `能力卡 "${cardId}" 缺少服务端资源（${entry.status.missing.join(', ')}），本次走裸基模`
    case 'ready':
      return ''
  }
}

export async function mountedStep(input: MountedStepInput): Promise<MountedStepResult> {
  const policy = input.policy ?? DEFAULT_ROUTE_POLICY
  const resolved = resolveCatalog(input.cards, input.inventory)
  const available = availableIds(resolved)
  const mountedCard = input.sessionState.cardId === undefined
    ? undefined
    : input.cards.find(card => card.id === input.sessionState.cardId)
  const mountedAvailable = mountedCard !== undefined && available.includes(mountedCard.id)
  const continuation = input.isToolContinuation ?? isToolContinuation(input.history)

  const explicit = input.directive
  const directiveEntry = explicit?.cardId === undefined
    ? undefined
    : resolved.find(entry => entry.card.id.toLowerCase() === explicit.cardId!.toLowerCase())
  const directiveCard = directiveEntry?.status.kind === 'ready' ? directiveEntry.card : undefined
  const scaleOnlyDirective = explicit !== undefined
    && explicit.none !== true
    && explicit.cardId === undefined
    && explicit.stateId === undefined
    && explicit.adapterId === undefined
    && explicit.adapterScale !== undefined

  let forced: Mount | undefined
  let forcedCard: CapabilityCard | undefined
  let forcedReason: string | undefined
  if (explicit !== undefined) {
    if (explicit.none === true) {
      forced = {}
      forcedReason = '用户要求不挂载（@unmount）'
    } else if (scaleOnlyDirective) {
      // Standalone `@scale:` overrides the currently mounted adapter's scale
      // without unmounting it; if no adapter is active, leave routing untouched.
      if (mountedAvailable && mountedCard?.mount.adapterId !== undefined) {
        forcedCard = mountedCard
        forced = {
          ...mountOf(mountedCard),
          adapterScale: explicit.adapterScale,
        }
        forcedReason = `用户覆盖 adapter 缩放（@scale:${explicit.adapterScale}）`
      }
    } else if (explicit.cardId !== undefined && directiveCard === undefined
      && explicit.stateId === undefined && explicit.adapterId === undefined) {
      // Explicit `@mount:<card>` targeting a missing, disabled, or unknown card
      // must not bypass catalog/inventory checks or send broken ids to the server.
      forced = {}
      forcedReason = cardUnavailableReason(directiveEntry, explicit.cardId)
    } else if (directiveCard !== undefined || explicit.stateId !== undefined || explicit.adapterId !== undefined) {
      const forcedStateId = explicit.stateId !== undefined
        ? (explicit.stateId === '' ? undefined : explicit.stateId)
        : directiveCard?.mount.stateId
      const forcedAdapterId = explicit.adapterId !== undefined
        ? (explicit.adapterId === '' ? undefined : explicit.adapterId)
        : directiveCard?.mount.adapterId
      const keptCardAdapter = directiveCard !== undefined
        && forcedAdapterId !== undefined
        && forcedAdapterId === directiveCard.mount.adapterId
      const forcedAdapterVersion = keptCardAdapter ? directiveCard.mount.adapterVersion : undefined
      const forcedAdapterScale = forcedAdapterId === undefined
        ? undefined
        : (explicit.adapterScale ?? (keptCardAdapter ? directiveCard.mount.adapterScale : undefined))
      forcedCard = directiveCard
      forced = {
        ...forcedStateId === undefined ? {} : { stateId: forcedStateId },
        ...forcedAdapterId === undefined ? {} : { adapterId: forcedAdapterId },
        ...forcedAdapterScale === undefined ? {} : { adapterScale: forcedAdapterScale },
        ...forcedAdapterVersion === undefined ? {} : { adapterVersion: forcedAdapterVersion },
      }
      forcedReason = '用户直接指定（指令）'
    }
  }

  const dispatch = forced !== undefined
    ? { trigger: 'directive' as const, route: false }
    : continuation && (input.sessionState.cardId === undefined || mountedAvailable)
      ? { trigger: 'keep' as const, route: false }
      : dispatchRoute({
        state: input.sessionState,
        policy,
        text: input.task,
        available,
        ...mountedCard === undefined ? {} : { mountedCard },
      })

  let decision: RouteDecision | undefined
  if (dispatch.route) {
    const routeHooks: StepHooks | undefined = input.onRouteTrace === undefined
      ? undefined
      : { trace: input.onRouteTrace }
    decision = await routeOrDecline({
      task: input.task,
      resolved,
      // Explicitly pass `{}` when routerMount is empty so a model's static
      // stateId/adapterId never leaks into routing.
      generator: withMount(
        input.generator,
        input.routerMount === undefined || isEmptyMount(input.routerMount) ? {} : input.routerMount,
      ),
      config: { ...input.config, thinking: 'off' },
      ...routeHooks === undefined ? {} : { hooks: routeHooks },
      ...input.signal === undefined ? {} : { signal: input.signal },
      ...input.sessionId === undefined ? {} : { sessionId: `route:${input.sessionId}` },
      ...input.cwd === undefined ? {} : { cwd: input.cwd },
    })
  }

  // Only advance `messagesSinceRoute` once per user turn (never on tool-loop
  // continuation steps or one-shot directives).
  const sessionState = decision !== undefined
    ? applyRouteResult(input.sessionState, { card: decision.card, via: decision.via, routedOn: input.task })
    : forced !== undefined || continuation
      ? input.sessionState
      : recordKeptMessage(input.sessionState)

  const effectiveCard = forced !== undefined ? forcedCard : decision === undefined ? mountedCard : decision.card
  const mount: Mount = forced !== undefined ? forced : effectiveCard === undefined ? {} : mountOf(effectiveCard)
  const mountTrace: MountTrace = {
    cardId: effectiveCard?.id ?? '',
    trigger: dispatch.trigger,
    reason: forced !== undefined
      ? (forcedReason ?? '用户直接指定（指令）')
      : decision?.reason ?? (continuation ? 'kept mount within tool turn' : 'kept the mounted capability'),
    via: forced !== undefined ? (isEmptyMount(mount) ? 'exit' : 'model') : decision?.via ?? 'exit',
    ...mount.stateId === undefined ? {} : { stateId: mount.stateId },
    ...mount.adapterId === undefined ? {} : { adapterId: mount.adapterId },
    ...mount.adapterScale === undefined ? {} : { adapterScale: mount.adapterScale },
    repairs: decision?.repairs ?? [],
    generations: decision?.generations ?? 0,
    promptTokens: decision?.promptTokens ?? 0,
    completionTokens: decision?.completionTokens ?? 0,
  }

  input.onMountDecided?.(mountTrace)
  const generator = withMount(input.generator, mount)

  const step = await decideStep({
    history: input.history,
    tools: input.tools,
    config: input.config,
    generator,
    ...input.hooks === undefined ? {} : { hooks: input.hooks },
    ...input.relay === undefined ? {} : { relay: input.relay },
    ...input.signal === undefined ? {} : { signal: input.signal },
    ...input.sessionId === undefined ? {} : { sessionId: input.sessionId },
    ...input.cwd === undefined ? {} : { cwd: input.cwd },
    ...effectiveCard?.system !== undefined
      ? { rawSystem: effectiveCard.system }
      : input.systemHead === undefined ? {} : { systemHead: input.systemHead },
  })

  return {
    ...step,
    mount: mountTrace,
    sessionState,
  }
}
