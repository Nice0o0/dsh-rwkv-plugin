// Capability cards: the local catalog that tells the router model what can be
// mounted. rwkv_lightning_cuda / RWKV-Infer4CUDA's /v1/state/list and
// /v1/adapters return ids and tensor shapes but no semantics, so the
// descriptions here are what the router reasons over. Every card is verified
// against the server inventory; a card whose artifacts are missing is marked
// unavailable instead of being silently offered.
//
// Pure module: no DSH runtime and no Node I/O, so the routing prompt can be
// rendered and tested on its own.

import { cleanChatText } from './prompt.ts'

/** What a card actually mounts on rwkv_lightning_cuda / RWKV-Infer4CUDA. */
export interface MountSpec {
  /** Uploaded .pth state id from /v1/state/upload. */
  readonly stateId?: string
  /** Registered adapter id from /v1/adapters. */
  readonly adapterId?: string
  /** Absolute effective scale; the manifest's scale applies when omitted. */
  readonly adapterScale?: number
  /** Pinned adapter content version; newest registered applies when omitted. */
  readonly adapterVersion?: string
}

export interface CapabilityCard {
  /** Stable id the router writes into the tool call. */
  readonly id: string
  /** One-line, task-oriented name as the router sees it. */
  readonly name: string
  /**
   * What the capability makes the model better at, phrased as the user requests
   * it would serve ("generate SVG graphics from a description").
   */
  readonly description: string
  /** Free-form tags that help disambiguate related cards ("svg", "graphics"). */
  readonly tags?: readonly string[]
  readonly mount: MountSpec
  /**
   * Optional system block to use while this capability is mounted, replacing
   * the harness instructions. Omitted keeps the harness instructions.
   */
  readonly system?: string
  /** Set false to disable a card without removing it from the catalog. */
  readonly enabled?: boolean
}

export interface CardFile {
  /** Catalog format version; currently 1. */
  readonly version: number
  /** Cards are matched case-insensitively on id; duplicates are rejected. */
  readonly cards: readonly CapabilityCard[]
}

/** Everything the catalog needs to know about one server, fetched once. */
export interface ServerInventory {
  readonly stateIds: readonly string[]
  readonly adapterIds: readonly string[]
}

export type CardStatus =
  /** Every referenced state/adapter exists on the server. */
  | { readonly kind: 'ready' }
  /** References something the server does not have. */
  | { readonly kind: 'missing', readonly missing: readonly string[] }
  /** Mounts nothing, so it can never change the model's behaviour. */
  | { readonly kind: 'empty' }
  /** Disabled by the catalog author. */
  | { readonly kind: 'disabled' }

export interface ResolvedCard {
  readonly card: CapabilityCard
  readonly status: CardStatus
}

export class CardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CardError'
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown, field: string, at: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new CardError(`${at}: ${field} must be a non-empty string`)
  return value.trim()
}

function optionalString(value: unknown, field: string, at: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new CardError(`${at}: ${field} must be a string`)
  return value.trim() === '' ? undefined : value.trim()
}

function parseMount(value: unknown, at: string): MountSpec {
  if (value === undefined || value === null) return {}
  if (!isObject(value)) throw new CardError(`${at}: mount must be an object`)
  const stateId = optionalString(value.stateId ?? value.state_id, 'mount.stateId', at)
  const adapterId = optionalString(value.adapterId ?? value.adapter_id, 'mount.adapterId', at)
  const adapterVersion = optionalString(value.adapterVersion ?? value.adapter_version, 'mount.adapterVersion', at)
  const rawScale = value.adapterScale ?? value.adapter_scale
  let adapterScale: number | undefined
  if (rawScale !== undefined && rawScale !== null) {
    if (typeof rawScale !== 'number' || !Number.isFinite(rawScale)) {
      throw new CardError(`${at}: mount.adapterScale must be a finite number`)
    }
    adapterScale = rawScale
  }
  return {
    ...stateId === undefined ? {} : { stateId },
    ...adapterId === undefined ? {} : { adapterId },
    ...adapterScale === undefined ? {} : { adapterScale },
    ...adapterVersion === undefined ? {} : { adapterVersion },
  }
}

function parseCard(value: unknown, index: number): CapabilityCard {
  const at = `cards[${index}]`
  if (!isObject(value)) throw new CardError(`${at} must be an object`)
  const id = nonEmptyString(value.id, 'id', at)
  const name = nonEmptyString(value.name ?? value.id, 'name', at)
  const description = nonEmptyString(value.description, 'description', at)
  const tags = Array.isArray(value.tags)
    ? value.tags.map((tag, tagIndex) => nonEmptyString(tag, `tags[${tagIndex}]`, at))
    : undefined
  if (value.tags !== undefined && !Array.isArray(value.tags)) throw new CardError(`${at}: tags must be an array`)
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') {
    throw new CardError(`${at}: enabled must be a boolean`)
  }
  const system = optionalString(value.system, 'system', at)
  return {
    id,
    name,
    description,
    ...tags === undefined || tags.length === 0 ? {} : { tags },
    mount: parseMount(value.mount, at),
    ...system === undefined ? {} : { system },
    ...value.enabled === undefined ? {} : { enabled: value.enabled },
  }
}

/** Parses and validates a catalog file. Duplicate ids are an error, not a silent override. */
export function parseCardFile(raw: unknown): CapabilityCard[] {
  if (!isObject(raw)) throw new CardError('catalog must be a JSON object')
  const version = raw.version ?? 1
  if (version !== 1) throw new CardError(`unsupported catalog version ${String(version)}; this build reads version 1`)
  if (!Array.isArray(raw.cards)) throw new CardError('catalog.cards must be an array')
  const cards = raw.cards.map(parseCard)
  const seen = new Set<string>()
  for (const card of cards) {
    const key = card.id.toLowerCase()
    if (seen.has(key)) throw new CardError(`duplicate card id "${card.id}"`)
    seen.add(key)
  }
  return cards
}

/** Which state/adapter ids a card references, in a stable order. */
export function referencedIds(card: CapabilityCard): string[] {
  return [
    ...card.mount.stateId === undefined ? [] : [card.mount.stateId],
    ...card.mount.adapterId === undefined ? [] : [card.mount.adapterId],
  ]
}

/** Classifies a card against a server inventory. */
export function resolveCard(card: CapabilityCard, inventory: ServerInventory): ResolvedCard {
  if (card.enabled === false) return { card, status: { kind: 'disabled' } }
  if (card.mount.stateId === undefined && card.mount.adapterId === undefined) return { card, status: { kind: 'empty' } }
  const states = new Set(inventory.stateIds)
  const adapters = new Set(inventory.adapterIds)
  const missing: string[] = []
  if (card.mount.stateId !== undefined && !states.has(card.mount.stateId)) missing.push(`state:${card.mount.stateId}`)
  if (card.mount.adapterId !== undefined && !adapters.has(card.mount.adapterId)) missing.push(`adapter:${card.mount.adapterId}`)
  return missing.length === 0 ? { card, status: { kind: 'ready' } } : { card, status: { kind: 'missing', missing } }
}

export function resolveCatalog(cards: readonly CapabilityCard[], inventory: ServerInventory): ResolvedCard[] {
  return cards.map(card => resolveCard(card, inventory))
}

/** One catalog line per ready card, in the flat shape RWKV expects. */
export function describeCard(card: CapabilityCard): string {
  const parts: string[] = []
  if (card.mount.stateId !== undefined) parts.push('state')
  if (card.mount.adapterId !== undefined) parts.push(`adapter${card.mount.adapterScale === undefined ? '' : `@${card.mount.adapterScale}`}`)
  const tags = card.tags === undefined ? '' : ` [${card.tags.join(', ')}]`
  return `${card.name} (${parts.join(' + ')}): ${cleanChatText(card.description)}${tags}`
}

/** The capability list handed to the router; only ready cards are listed. */
export function renderCatalogForRouter(resolved: readonly ResolvedCard[]): { readonly text: string; readonly ready: readonly CapabilityCard[] } {
  const ready = resolved.filter(entry => entry.status.kind === 'ready').map(entry => entry.card)
  if (ready.length === 0) return { text: '', ready }
  const lines = ready.map(card => `- ${card.id} — ${describeCard(card)}`)
  return { text: lines.join('\n'), ready }
}

/** Cards that exist but cannot be mounted, for the settings page and the log. */
export function unavailableCards(resolved: readonly ResolvedCard[]): { readonly id: string; readonly reason: string }[] {
  return resolved.flatMap(({ card, status }) => {
    switch (status.kind) {
      case 'ready':
        return []
      case 'missing':
        return [{ id: card.id, reason: `not on the server: ${status.missing.join(', ')}` }]
      case 'empty':
        return [{ id: card.id, reason: 'mounts no state or adapter' }]
      case 'disabled':
        return [{ id: card.id, reason: 'disabled in the catalog' }]
    }
  })
}

/** Finds a card by the id the router wrote, case-insensitively. */
export function findCard(cards: readonly CapabilityCard[], id: string): CapabilityCard | undefined {
  const key = id.trim().toLowerCase()
  return cards.find(card => card.id.toLowerCase() === key)
}
