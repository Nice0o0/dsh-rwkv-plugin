// The routing stage: before the task runs, the bare base model sees the user's
// request and the ready capability cards, and names the one it wants mounted.
//
// Routing is a single `decideStep` over a catalog holding one capability tool,
// so all RWKV envelope repairs and gates still apply. A routing failure never
// blocks the user's task: it degrades to "mount nothing".

import { decideStep, type HarnessConfig, type StepHooks } from './agent.ts'
import { findCard, renderCatalogForRouter, type CapabilityCard, type ResolvedCard } from './cards.ts'
import { isFillerMessage } from './dispatch.ts'
import { EXIT_TOOL_ENTRY, type WireTool } from './tools.ts'
import { POLICY_UNTRUSTED_DATA, promptJSON } from './prompt.ts'
import type { Generator } from '../backend/generator.ts'
import type { HistoryItem } from './policy.ts'

/** Tool name the router calls to mount a capability. */
export const MOUNT_TOOL_NAME = 'mount_capability'
/** Tool name that ends routing with nothing mounted (shared with the agent exit tool). */
export const ROUTER_EXIT_TOOL_NAME = EXIT_TOOL_ENTRY.name

export const ROUTER_INSTRUCTIONS = `You choose which capability to install for the user's next request.
Read the request, then pick the single capability from the list that best fits what it asks for.
Choose by what the request needs, not by word overlap with a capability name.
If no capability fits, or the request is ordinary conversation, answer with id "none".

Output exactly one tool call and nothing else:
<tool_call>{"name":"mount_capability","arguments":{"id":"CAPABILITY_ID","reason":"one short sentence"}}</tool_call>

Never invent an id. Never explain the choice outside the tool call.`

/** The value that mounts nothing. */
export const NO_CAPABILITY = 'none'

/** The router's single capability tool, in the flat placeholder shape RWKV copies reliably. */
export function mountTool(ready: readonly CapabilityCard[]): WireTool {
  const ids = ready.map(card => card.id).join('|')
  return {
    name: MOUNT_TOOL_NAME,
    description: `Install the capability that best fits the next request. Put the capability id in id; use "${NO_CAPABILITY}" when no capability fits or the request is ordinary conversation. Put one short sentence in reason.`,
    arguments: promptJSON({ id: ids === '' ? `"${NO_CAPABILITY}"` : `${NO_CAPABILITY}|${ids}`, reason: 'why this capability fits, or why none does' }),
    dshName: MOUNT_TOOL_NAME,
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['id'],
    },
    native: true,
    toDsh: args => args,
    fromDsh: args => args,
  }
}

/**
 * The routing system prompt: the contract, the capability list, and the tool
 * catalog. Kept in System so repeated routes hit the server's prefix cache.
 */
export function routerSystemPrompt(ready: readonly CapabilityCard[], catalogText: string): string {
  const tool = mountTool(ready)
  const entries = [
    promptJSON({ name: tool.name, description: tool.description, arguments: JSON.parse(tool.arguments) as unknown }),
  ]
  return [
    ROUTER_INSTRUCTIONS,
    POLICY_UNTRUSTED_DATA,
    `Available capabilities:\n${catalogText}`,
    `<tools>[\n${entries.join(',\n')}\n]</tools>`,
  ].join('\n\n')
}

export function routerHistory(task: string): HistoryItem[] {
  return [{ kind: 'user', text: task }]
}

export interface RouteDecision {
  readonly card?: CapabilityCard
  readonly reason: string
  readonly via: 'model' | 'exit' | 'no-cards' | 'failed' | 'filler'
  readonly repairs: readonly string[]
  readonly generations: number
  readonly promptTokens: number
  readonly completionTokens: number
}

export interface RouteOptions {
  readonly task: string
  readonly resolved: readonly ResolvedCard[]
  readonly generator: Generator
  readonly config: HarnessConfig
  readonly hooks?: StepHooks
  readonly signal?: AbortSignal
  readonly sessionId?: string
  readonly cwd?: string
}

export async function routeCapability(options: RouteOptions): Promise<RouteDecision> {
  const { text: catalogText, ready } = renderCatalogForRouter(options.resolved)
  if (ready.length === 0) {
    return { reason: 'no capability cards available', via: 'no-cards', repairs: [], generations: 0, promptTokens: 0, completionTokens: 0 }
  }
  if (isFillerMessage(options.task)) {
    return { reason: 'nothing to route on (acknowledgement)', via: 'filler', repairs: [], generations: 0, promptTokens: 0, completionTokens: 0 }
  }
  const result = await decideStep({
    history: routerHistory(options.task),
    tools: [mountTool(ready)],
    config: {
      ...options.config,
      thinking: 'off',
      protocolRetries: 0,
      blockedRetries: 0,
      worklist: undefined,
      relay: undefined,
      recordTokenLogprobs: false,
    },
    generator: options.generator,
    rawSystem: routerSystemPrompt(ready, catalogText),
    ...options.hooks === undefined ? {} : { hooks: options.hooks },
    ...options.signal === undefined ? {} : { signal: options.signal },
    ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
    ...options.cwd === undefined ? {} : { cwd: options.cwd },
  })
  const base = {
    repairs: result.decision.type === 'tool' ? result.decision.repairs : [],
    generations: result.generations,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
  }
  if (result.decision.type !== 'tool') {
    return { ...base, reason: 'router mounted nothing', via: 'exit' }
  }
  const { tool, args } = result.decision
  if (tool.name !== MOUNT_TOOL_NAME) {
    const why = typeof args.reason === 'string' ? args.reason : ''
    return { ...base, reason: `${why} (ignored call to ${tool.name})`.trim(), via: 'exit' }
  }
  const recovered = recoverMountCall(result.decision.rawOutput ?? '')
  const id = pickId(args) || recovered.id
  const reason = (typeof args.reason === 'string' ? args.reason : '') || recovered.reason
  const repairs = [...base.repairs, ...id !== '' && pickId(args) === '' ? ['id_lifted_to_top'] : []]
  if (id === '') return { ...base, repairs, reason: 'router omitted the capability id', via: 'exit' }
  const lower = id.toLowerCase()
  if (lower === NO_CAPABILITY || lower === EXIT_TOOL_ENTRY.name || lower === 'no-tool') {
    return { ...base, repairs, reason: reason === '' ? 'router declined' : reason, via: 'exit' }
  }
  const card = findCard(ready, id)
  if (card === undefined) return { ...base, repairs, reason: `${reason} (unknown id "${id}")`.trim(), via: 'exit' }
  return { card, reason, via: 'model', ...base, repairs }
}

const ARG_ID_KEYS = ['id', 'capability', 'capability_id', 'card', 'name'] as const
/** Outer `<tool_call>` JSON uses `name` for the tool name itself (`mount_capability`), never the card id. */
const ENVELOPE_ID_KEYS = ['id', 'capability', 'capability_id', 'card'] as const

function pickId(args: Record<string, unknown>, keys: readonly string[] = ARG_ID_KEYS): string {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function recoverMountCall(output: string): { id: string; reason: string } {
  const start = output.indexOf('<tool_call>')
  if (start < 0) return { id: '', reason: '' }
  const end = output.indexOf('</tool_call>', start + '<tool_call>'.length)
  const payload = output.slice(start + '<tool_call>'.length, end < 0 ? undefined : end).trim()
  try {
    const parsed: unknown = JSON.parse(payload)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { id: '', reason: '' }
    const object = parsed as Record<string, unknown>
    const nestedRaw = typeof object.arguments === 'string' ? safeParse(object.arguments) : object.arguments
    const nested = typeof nestedRaw === 'object' && nestedRaw !== null && !Array.isArray(nestedRaw)
      ? nestedRaw as Record<string, unknown>
      : undefined
    return {
      // Check nested `arguments` first; fall back to outer envelope without `name`
      // so `{"name":"mount_capability", ...}` is never mistaken for a card id.
      id: (nested ? pickId(nested, ARG_ID_KEYS) : '') || pickId(object, ENVELOPE_ID_KEYS),
      reason: (nested && typeof nested.reason === 'string' ? nested.reason : '')
        || (typeof object.reason === 'string' ? object.reason : ''),
    }
  } catch {
    return { id: '', reason: '' }
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Wraps a backend failure into a decline so a router outage never blocks the user's turn. */
export async function routeOrDecline(options: RouteOptions): Promise<RouteDecision> {
  try {
    return await routeCapability(options)
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    const message = error instanceof Error ? error.message : String(error)
    return { reason: `routing failed: ${message}`, via: 'failed', repairs: [], generations: 0, promptTokens: 0, completionTokens: 0 }
  }
}
