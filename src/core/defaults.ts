// Shared scalar and sampling defaults across the host plugin, headless CLI,
// pipeline teacher overlay, and browser settings UI. Kept free of Node and
// WASM imports so browser bundles can import directly without side effects.

export interface SamplingDefaults {
  readonly temperature: number
  readonly topK: number
  readonly topP: number
  readonly presencePenalty: number
  readonly frequencyPenalty: number
  readonly penaltyDecay: number
}

export const AGENT_FAST_SAMPLING: SamplingDefaults = {
  temperature: 0.35,
  topK: 65536,
  topP: 0.85,
  presencePenalty: 0.5,
  frequencyPenalty: 0.2,
  penaltyDecay: 0.996,
}

/**
 * Config-side sampling input: any subset of the preset. `null` fields are
 * kept so validation can report them instead of silently falling back.
 */
export interface SamplingOverrides {
  readonly temperature?: number | null
  readonly topK?: number | null
  readonly topP?: number | null
  readonly presencePenalty?: number | null
  readonly frequencyPenalty?: number | null
  readonly penaltyDecay?: number | null
}

/**
 * Resolves a partial sampling override on top of the agent-fast preset and
 * validates every field, so a typo in a `--plugin-config` JSON fails with a
 * readable message instead of silently producing an unusable generation.
 * No override returns the preset values unchanged (byte-identical defaults for
 * every existing caller).
 *
 * IMPORTANT: this function is also used as a schemastery `transform` callback
 * for the plugin config schema. Schemastery serializes such a callback with
 * `Function#toString` and the settings form rehydrates it with `new Function`,
 * so the body must stay closure-free: no module-scope constants or helpers.
 */
export function resolveSampling(overrides?: SamplingOverrides | null): SamplingDefaults {
  const preset = {
    temperature: 0.35,
    topK: 65536,
    topP: 0.85,
    presencePenalty: 0.5,
    frequencyPenalty: 0.2,
    penaltyDecay: 0.996,
  }
  const error = (message: string): Error => new Error(`invalid sampling config: ${message}`)
  if (overrides === undefined || overrides === null) return preset
  if (typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw error(`sampling must be a JSON object (got ${Array.isArray(overrides) ? 'array' : typeof overrides})`)
  }
  const given = overrides as Record<string, unknown>
  const allowed = ['temperature', 'topK', 'topP', 'presencePenalty', 'frequencyPenalty', 'penaltyDecay']
  const unknown = Object.keys(given).filter(key => !allowed.includes(key))
  if (unknown.length > 0) throw error(`unknown field(s) ${unknown.join(', ')}; allowed fields: ${allowed.join(', ')}`)
  const read = (key: string): unknown => (
    Object.prototype.hasOwnProperty.call(given, key) ? given[key] : (preset as Record<string, number>)[key]
  )
  const number = (name: string, value: unknown, options: { minExclusive?: number; max?: number }): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw error(`sampling.${name} must be a finite number (got ${JSON.stringify(value)})`)
    }
    if (options.minExclusive !== undefined && value <= options.minExclusive) {
      throw error(`sampling.${name} must be > ${options.minExclusive} (got ${value})`)
    }
    if (options.max !== undefined && value > options.max) {
      throw error(`sampling.${name} must be <= ${options.max} (got ${value})`)
    }
    return value
  }
  const integer = (name: string, value: unknown): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw error(`sampling.${name} must be a non-negative integer (got ${JSON.stringify(value)})`)
    }
    return value
  }
  return {
    temperature: number('temperature', read('temperature'), { minExclusive: 0 }),
    topK: integer('topK', read('topK')),
    topP: number('topP', read('topP'), { minExclusive: 0, max: 1 }),
    presencePenalty: number('presencePenalty', read('presencePenalty'), {}),
    frequencyPenalty: number('frequencyPenalty', read('frequencyPenalty'), {}),
    penaltyDecay: number('penaltyDecay', read('penaltyDecay'), { minExclusive: 0, max: 1 }),
  }
}

export type EditMode = 'tolerant' | 'line-edit' | 'literal'
export type HistoryMode = 'auto-fold' | 'full' | 'relay' | 'worklist'

export const DEFAULT_EDIT_MODE: EditMode = 'tolerant'
export const DEFAULT_HISTORY_MODE: HistoryMode = 'auto-fold'

export const DEFAULT_MAX_STEPS = 30
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 2
export const DEFAULT_PROTOCOL_RETRIES = 2
export const DEFAULT_DECISION_MAX_TOKENS = 8192
export const DEFAULT_ANSWER_MAX_TOKENS = 8192

export const DEFAULT_RELAY_BUDGET_TOKENS = 8000
export const DEFAULT_RELAY_CARD_MAX_TOKENS = 768

export const DEFAULT_WORKLIST_MIN_FOLD_TOKENS = 8000
export const DEFAULT_ACTIVE_WORKLIST_BUDGET_TOKENS = 12000
export const DEFAULT_WORKLIST_BUDGET_TOKENS = 22500
export const DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS = 15000
export const DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS = 250
export const DEFAULT_WORKLIST_HARD_SLACK_TOKENS = 3000
export const DEFAULT_AUTOFOLD_HARD_SLACK_TOKENS = 1000
export const DEFAULT_AUTOFOLD_HARD_CAP_TOKENS = 23500
export const DEFAULT_BACKBONE_MAX_TOKENS = 5000
export const DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS = 3500
export const DEFAULT_KEEP_RECENT_PAIRS = 2
export const DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS = 3

export const DEFAULT_COMPRESS_REQUEST = false
export const COMPRESS_REQUEST_MIN_BYTES = 4096

export const FOLDED_OUTPUT_MARKER = '[Old '
