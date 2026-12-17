// Canonical Wire Profile contract shared by online inference (`dsh-rwkv-plugin`),
// offline training compilers (`scripts/render-wire.ts`), and evaluation provenance.
//
// Any change to model-visible wire bytes or profile fields deterministically
// changes `wireProfileSha256(profile)`, preventing silent train/infer drift.

import { createHash } from 'node:crypto'
import {
  DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS,
  DEFAULT_AUTOFOLD_HARD_CAP_TOKENS,
  DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS,
  DEFAULT_EDIT_MODE,
  DEFAULT_HISTORY_MODE,
  DEFAULT_WORKLIST_BUDGET_TOKENS,
  DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS,
  DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS,
  type EditMode,
  type HistoryMode,
} from './defaults.ts'
import { DEFAULT_POST_TOOL_REMINDER_MODE, type PostToolReminderMode } from './policy.ts'
import { collapseBlock } from './prompt.ts'
import type { ThinkingMode } from './thinking.ts'

export type TurnStopMode = 'eod_token0' | 'user_prefix'

export interface WireProfile {
  readonly id: string
  readonly thinking: ThinkingMode
  readonly historyEmptyThink: boolean
  readonly historyThinkMaxTokens: number
  readonly keepCompletedTurnReasoning: boolean
  readonly omitEmptyHistoryThink: boolean
  readonly historyMode: HistoryMode
  readonly postToolReminderMode: PostToolReminderMode
  readonly editMode: EditMode
  readonly turnStopMode: TurnStopMode
  readonly tolerantEditHints: boolean
  readonly bashLogHygiene: boolean
  readonly worklistBudgetTokens: number
  readonly worklistEpochTargetTokens: number
  readonly worklistKeepRecentPairs: number
  readonly worklistExemptResultTokens: number
  readonly worklistBackboneMaxTokens: number
  readonly worklistHardCapTokens: number
}

/** Legacy V3.1 default profile (backward-compatible with existing historyEmptyThink=true checkpoints). */
export const WIRE_PROFILE_LEGACY_V1: WireProfile = {
  id: 'v1-legacy',
  thinking: 'full',
  historyEmptyThink: true,
  historyThinkMaxTokens: 0,
  keepCompletedTurnReasoning: false,
  omitEmptyHistoryThink: false,
  historyMode: DEFAULT_HISTORY_MODE,
  postToolReminderMode: DEFAULT_POST_TOOL_REMINDER_MODE,
  editMode: DEFAULT_EDIT_MODE,
  turnStopMode: 'user_prefix',
  tolerantEditHints: false,
  bashLogHygiene: false,
  worklistBudgetTokens: DEFAULT_WORKLIST_BUDGET_TOKENS,
  worklistEpochTargetTokens: DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS,
  worklistKeepRecentPairs: DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS,
  worklistExemptResultTokens: DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS,
  worklistBackboneMaxTokens: DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS,
  worklistHardCapTokens: DEFAULT_AUTOFOLD_HARD_CAP_TOKENS,
}

/**
 * Canonical next-gen profile (`Wire Profile v2-adaptive-eod`):
 *   - bare `Assistant:` adaptive thinking (`thinking='auto'`)
 *   - preserved 60/40 token-capped past reasoning (`historyThinkMaxTokens=160`)
 *   - cross-turn completed reasoning preserved (`keepCompletedTurnReasoning=true`)
 *   - zero synthetic empty `<think></think>` shells (`omitEmptyHistoryThink=true`)
 *   - single `eod_token0` stop protocol (`end_target: 0` + `<EOD>` sentinel)
 *   - `auto-fold v2`, dual `User:` post-tool reminder (`current_turn`), `editMode='tolerant'`
 */
export const WIRE_PROFILE_V2_ADAPTIVE_EOD: WireProfile = {
  id: 'v2-adaptive-eod',
  thinking: 'auto',
  historyEmptyThink: false,
  historyThinkMaxTokens: 160,
  keepCompletedTurnReasoning: true,
  omitEmptyHistoryThink: true,
  historyMode: 'auto-fold',
  postToolReminderMode: 'current_turn',
  editMode: 'tolerant',
  turnStopMode: 'eod_token0',
  tolerantEditHints: false,
  bashLogHygiene: false,
  worklistBudgetTokens: DEFAULT_WORKLIST_BUDGET_TOKENS,
  worklistEpochTargetTokens: DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS,
  worklistKeepRecentPairs: DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS,
  worklistExemptResultTokens: DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS,
  worklistBackboneMaxTokens: DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS,
  worklistHardCapTokens: DEFAULT_AUTOFOLD_HARD_CAP_TOKENS,
}

/** Opt-in A/B variant of `v2-adaptive-eod` with pre-loop tolerant edit hints & bash log hygiene enabled. */
export const WIRE_PROFILE_V2_ADAPTIVE_EOD_HYGIENE: WireProfile = {
  ...WIRE_PROFILE_V2_ADAPTIVE_EOD,
  id: 'v2-adaptive-eod-hygiene',
  tolerantEditHints: true,
  bashLogHygiene: true,
}

export const WIRE_PROFILES: Readonly<Record<string, WireProfile>> = {
  'v1-legacy': WIRE_PROFILE_LEGACY_V1,
  'v2-adaptive-eod': WIRE_PROFILE_V2_ADAPTIVE_EOD,
  'v2-adaptive-eod-hygiene': WIRE_PROFILE_V2_ADAPTIVE_EOD_HYGIENE,
}

export function resolveWireProfile(
  profileId?: string,
  overrides?: Partial<WireProfile>,
): WireProfile {
  const base = profileId === undefined || profileId === ''
    ? WIRE_PROFILE_V2_ADAPTIVE_EOD
    : WIRE_PROFILES[profileId]
  if (base === undefined) {
    throw new Error(`unknown wire profile "${profileId}"; available: ${Object.keys(WIRE_PROFILES).join(', ')}`)
  }
  if (!overrides || Object.keys(overrides).length === 0) return base
  return { ...base, ...overrides }
}

/** Stable sorted-key JSON serialization for hashing (excludes nothing that affects wire bytes). */
export function canonicalWireProfileJson(profile: WireProfile): string {
  const keys = Object.keys(profile).sort() as (keyof WireProfile)[]
  const ordered: Record<string, unknown> = {}
  for (const key of keys) ordered[key] = profile[key]
  return JSON.stringify(ordered)
}

/** Full 64-hex SHA256 fingerprint of a resolved WireProfile. */
export function wireProfileSha256(profile: WireProfile): string {
  return createHash('sha256').update(canonicalWireProfileJson(profile), 'utf8').digest('hex')
}

const DATE_LINE_RE = /(?:^|\n)Current date:[^\n]*/g

/**
 * 16-hex SHA256 of the normalized System block (stripping optional Current date line),
 * matching `pack_diff_gate.py:extract_system_prompt_hash`.
 */
export function systemPromptSha256(systemText: string): string {
  const body = systemText.startsWith('System:') ? systemText : `System: ${systemText}`
  const norm = body.replace(DATE_LINE_RE, '').replace(/\n{3,}/g, '\n\n').trim()
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16)
}

/**
 * Format the supervised target completion bytes that immediately follow a rendered
 * prompt under `profile` (`Assistant:` for `auto`, `Assistant: <think` for `full`).
 *
 * For `thinking='auto'`, leads with a single ASCII space (`" <think>..."` or `" <action>"`)
 * so `"Assistant:" + target` never splits the leading token and never fabricates empty `<think></think>`.
 */
export function formatWireTarget(
  profile: Pick<WireProfile, 'thinking' | 'turnStopMode'>,
  reasoning: string | undefined,
  action: string,
): { readonly text: string; readonly endTarget: 0 | null } {
  const cleanReasoning = reasoning ? collapseBlock(reasoning) : ''
  const cleanAction = collapseBlock(action)
  let body: string
  if (profile.thinking === 'auto') {
    body = cleanReasoning !== ''
      ? ` <think>${cleanReasoning}</think>${cleanAction}`
      : ` ${cleanAction}`
  } else if (profile.thinking === 'full') {
    body = `>${cleanReasoning}</think>${cleanAction}`
  } else if (profile.thinking === 'empty') {
    body = `>${cleanAction}`
  } else {
    body = ` ${cleanAction}`
  }
  if (profile.turnStopMode === 'user_prefix') {
    return { text: `${body}\n\nUser:`, endTarget: null }
  }
  return { text: body, endTarget: 0 }
}

const EMPTY_HISTORY_THINK_RE = /(?:^|\n\n)Assistant: <think><\/think>/g

/** Count synthetic empty `<think></think>` shells on historical assistant turns in a rendered prompt. */
export function countEmptyHistoryThinkShells(prompt: string): number {
  const matches = prompt.match(EMPTY_HISTORY_THINK_RE)
  return matches ? matches.length : 0
}

/** Project a WireProfile into the subset of `rwkv-llm` plugin config keys for headless / eval launches. */
export function wireProfileToPluginConfig(profile: WireProfile): Record<string, unknown> {
  return {
    thinking: profile.thinking,
    historyEmptyThink: profile.historyEmptyThink,
    historyThinkMaxTokens: profile.historyThinkMaxTokens,
    keepCompletedTurnReasoning: profile.keepCompletedTurnReasoning,
    historyMode: profile.historyMode,
    postToolReminderMode: profile.postToolReminderMode,
    editMode: profile.editMode,
    tolerantEditHints: profile.tolerantEditHints,
    bashLogHygiene: profile.bashLogHygiene,
    worklistBudgetTokens: profile.worklistBudgetTokens,
    worklistEpochTargetTokens: profile.worklistEpochTargetTokens,
    worklistKeepRecentPairs: profile.worklistKeepRecentPairs,
    worklistExemptResultTokens: profile.worklistExemptResultTokens,
    worklistBackboneMaxTokens: profile.worklistBackboneMaxTokens,
    worklistHardCapTokens: profile.worklistHardCapTokens,
  }
}
