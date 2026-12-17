// Context-folding orchestrator shared by `auto-fold` (`passive: true`) and
// active stateful worklist (`todo_plan` + `todo_update`).
//
// Submodules:
//   - `todo-state.ts`: active `todo_plan` / `todo_update` state transitions & UI projection
//   - `fold-pairs.ts`: pair extraction, completed-turn backbone, `foldedUnreadPaths`, unedited-read pinning
//   - `fold-window.ts`: active-turn window assembly, reminder replay, sliding/epoch/in-place cuts, hardCap safety valve
//
// Shared by the student plugin (`decideStep`), the teacher overlay (`teacher.ts`)
// and the training exporter (`export.ts`) so prompt bytes match everywhere.

import { countTokens } from '../tokenizer.ts'
import {
  DEFAULT_ACTIVE_WORKLIST_BUDGET_TOKENS,
  DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS,
  DEFAULT_AUTOFOLD_HARD_CAP_TOKENS,
  DEFAULT_AUTOFOLD_HARD_SLACK_TOKENS,
  DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS,
  DEFAULT_BACKBONE_MAX_TOKENS,
  DEFAULT_KEEP_RECENT_PAIRS,
  DEFAULT_WORKLIST_BUDGET_TOKENS,
  DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS,
  DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS,
  DEFAULT_WORKLIST_HARD_SLACK_TOKENS,
  DEFAULT_WORKLIST_MIN_FOLD_TOKENS,
  FOLDED_OUTPUT_MARKER,
} from './defaults.ts'
import {
  collectPairs,
  foldCompletedTurn,
  foldCompletedTurnCompact,
  foldedUnreadPaths,
  historyItemPromptBytes,
  isRuntimeContextNote,
  itemsTokens,
} from './fold-pairs.ts'
import {
  buildActiveWindow,
  buildEpochJumpWindow,
  buildInPlaceFoldWindow,
  CHECKPOINT_NUDGE_COOLDOWN_STEPS,
  INIT_NUDGE_COOLDOWN_STEPS,
  nudgeTextOf,
  WORKLIST_CHECKPOINT_NUDGE,
  WORKLIST_INIT_NUDGE,
  type ActiveWindowResult,
  type ContextFoldEvent,
  type InternalNudge,
  type RecordedWorklistNudge,
  type WorklistNudgeKind,
} from './fold-window.ts'
import {
  DEFAULT_POST_TOOL_REMINDER_MODE,
  toolFailureReminder,
  transcriptEntries,
  type HistoryItem,
  type PostToolReminderMode,
  type TranscriptOptions,
} from './policy.ts'
import { cleanChatText, formatHistoryThink, type Entry } from './prompt.ts'
import { isWorklistTool } from './todo-state.ts'
import type { WireTool } from './tools.ts'

export {
  DEFAULT_ACTIVE_WORKLIST_BUDGET_TOKENS,
  DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS,
  DEFAULT_AUTOFOLD_HARD_CAP_TOKENS,
  DEFAULT_AUTOFOLD_HARD_SLACK_TOKENS,
  DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS,
  DEFAULT_BACKBONE_MAX_TOKENS,
  DEFAULT_KEEP_RECENT_PAIRS,
  DEFAULT_WORKLIST_BUDGET_TOKENS,
  DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS,
  DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS,
  DEFAULT_WORKLIST_HARD_SLACK_TOKENS,
  DEFAULT_WORKLIST_MIN_FOLD_TOKENS,
  FOLDED_OUTPUT_MARKER,
}

export {
  applyTodoPlan,
  applyTodoUpdate,
  formatWorklist,
  isNotedTodoUpdateCall,
  isWorklistTool,
  normalizeWorklistStatus,
  parsePlanItems,
  projectNativeTodos,
  TODO_PLAN_TOOL,
  TODO_UPDATE_TOOL,
  WORKLIST_TOOLS,
  type TodoUpdateInput,
  type WorklistItem,
  type WorklistStatus,
} from './todo-state.ts'

export { foldedUnreadPaths }

export {
  nudgeTextOf,
  WORKLIST_CHECKPOINT_NUDGE,
  WORKLIST_INIT_NUDGE,
  type ContextFoldEvent,
  type RecordedWorklistNudge,
  type WorklistNudgeKind,
}

export interface WorklistOptions {
  /** Minimum RWKV prompt tokens required before folding kicks in (legacy/active worklist). */
  readonly minFoldTokens?: number
  /** Total RWKV token high watermark (default: 22500 in auto-fold, 12000 in active worklist). */
  readonly budgetTokens: number
  /** Hard RWKV token safety ceiling (defaults to `budgetTokens + 1000` in auto-fold v2, `budgetTokens + 3000` in legacy). */
  readonly hardCapTokens?: number
  /** Maximum RWKV tokens kept for completed earlier user turns (default: 3500 in auto-fold v2, 5000 in worklist). */
  readonly backboneMaxTokens?: number
  /** Recent workspace call/result pairs kept verbatim across a fold (default: 3 in auto-fold v2, 2 in worklist). */
  readonly keepRecentPairs?: number
  /** Whether to retain the initial `todo_plan` pair in the folded active turn (default: true). */
  readonly keepInitialPlan?: boolean
  /** Whether to inject `WORKLIST_SYSTEM_GUIDANCE` into the system prompt (default: true). */
  readonly systemGuidance?: boolean
  /** Auto-fold (`passive: true`): omit active `todo_*` tools, guidance, and budget nudges. */
  readonly passive?: boolean
  /** Epoch-jump low watermark target in `auto-fold` (default: 15000 in auto-fold v2). */
  readonly epochTargetTokens?: number
  /** Pin up to one latest unedited `read` pair (<= 2400 tokens) across a fold boundary (default: false). */
  readonly pinUneditedRead?: boolean
  /** Module 1 (`auto-fold v2`): fold completed prior turns immediately on turn boundary (`<= backboneMaxTokens`). */
  readonly immediatePriorFold?: boolean
  /** Module 2 (`auto-fold v2`): mask old tool results in-place instead of pulling pairs into a top ledger. */
  readonly inPlaceMask?: boolean
  /** Module 2 (`auto-fold v2`): tool results below this RWKV token count are exempt from in-place masking (default: 250). */
  readonly exemptResultTokens?: number
}

export interface FoldWorklistInput {
  readonly systemTokens: number
  readonly minFoldTokens?: number
  readonly budgetTokens: number
  readonly hardCapTokens?: number
  readonly backboneMaxTokens?: number
  readonly keepRecentPairs?: number
  readonly keepInitialPlan?: boolean
  /** Extra per-step reminder tokens rendered after each result in active turn (`User: ${POST_TOOL_REMINDER_THINK}\n\n`). */
  readonly reminderTokens?: number
  /** Per-step post-tool reminder mode for accurate token accounting of ok vs failed results. */
  readonly postToolReminderMode?: PostToolReminderMode
  /** Tool catalog used to compute exact failure-reminder token overhead when a result failed. */
  readonly tools?: readonly WireTool[]
  /** False (default): include past step reasoning in token count; true: empty `<think></think>`. */
  readonly historyEmptyThink?: boolean
  /** Preserve final assistant reasoning on completed prior turns across fold boundaries. */
  readonly keepCompletedTurnReasoning?: boolean
  /** Optional deterministic RWKV token cap for past-step reasoning when `historyEmptyThink === false`. */
  readonly historyThinkMaxTokens?: number
  /** Omit synthetic empty `<think></think>` shells on empty-reasoning history items (matches `thinking: 'auto'`). */
  readonly omitEmptyHistoryThink?: boolean
  /** Exact non-withdrawn reminders recorded during teacher collection, used by export.ts for path-mapped parity. */
  readonly recordedNudges?: readonly RecordedWorklistNudge[]
  /** Legacy override for single-step tests. */
  readonly forceNudge?: boolean
  /** Whether to emit a live tail reminder on the current step (default: true). */
  readonly emitLiveNudge?: boolean
  /** Passive auto-fold mode: watermark-gated cross-turn & in-turn folding with zero nudges or todo checkpoints. */
  readonly passive?: boolean
  /** Optional epoch-jump target in passive auto-fold mode (0 disables). */
  readonly epochTargetTokens?: number
  /** Pin latest unedited `read` across a fold boundary (default: false). */
  readonly pinUneditedRead?: boolean
  /** Module 1 (`auto-fold v2`): fold completed prior turns immediately on turn boundary. */
  readonly immediatePriorFold?: boolean
  /** Module 2 (`auto-fold v2`): mask old tool results in-place. */
  readonly inPlaceMask?: boolean
  /** Module 2 (`auto-fold v2`): exempt short tool results `< exemptResultTokens` RWKV tokens. */
  readonly exemptResultTokens?: number
  /** Session working directory for normalizing relative vs absolute paths in `foldedUnread` & notes. */
  readonly cwd?: string
}

export interface WorklistFoldResult {
  readonly items: HistoryItem[]
  readonly duplicateFrom: number
  readonly promptTokens: number
  readonly nudge?: string
  readonly nudges?: readonly RecordedWorklistNudge[]
  readonly checkpointAt?: number
  readonly foldedUnread: readonly string[]
  readonly maskedCallIds?: ReadonlySet<string>
  readonly foldEvent?: ContextFoldEvent
}

export interface WorklistEntryOptions extends TranscriptOptions {
  readonly systemTokens: number
  readonly minFoldTokens?: number
  readonly budgetTokens: number
  readonly hardCapTokens?: number
  readonly backboneMaxTokens?: number
  readonly keepRecentPairs?: number
  readonly keepInitialPlan?: boolean
  readonly historyEmptyThink?: boolean
  readonly keepCompletedTurnReasoning?: boolean
  readonly historyThinkMaxTokens?: number
  readonly omitEmptyHistoryThink?: boolean
  readonly recordedNudges?: readonly RecordedWorklistNudge[]
  readonly forceNudge?: boolean
  readonly passive?: boolean
  readonly epochTargetTokens?: number
  readonly pinUneditedRead?: boolean
  readonly immediatePriorFold?: boolean
  readonly inPlaceMask?: boolean
  readonly exemptResultTokens?: number
  readonly cwd?: string
}

function truncateTextToBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 8) return '...'
  let lo = 0
  let hi = text.length
  const suffix = ' ...(truncated)'
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const candidate = `${text.slice(0, mid).trimEnd()}${suffix}`
    if (countTokens(`User: ${candidate}\n\n`) <= maxTokens) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? `${text.slice(0, lo).trimEnd()}${suffix}` : '...'
}

const PASS1_REASONING_MAX_TOKENS = 64

interface HistoryThinkOpts {
  readonly emptyThink: boolean
  readonly maxTokens?: number
  readonly keepReasoning: boolean
  readonly omitEmptyHistoryThink: boolean
}

interface PriorFoldOpts extends HistoryThinkOpts {
  readonly turnStart: number
  readonly passive: boolean
  readonly immediatePriorFold: boolean
  readonly minFoldTokens: number
  readonly backboneMax: number
  readonly baseFixed: number
  readonly cwd?: string
}

function foldPriorTurnsCompact(
  history: readonly HistoryItem[],
  userStarts: readonly number[],
  opts: Pick<PriorFoldOpts, 'emptyThink' | 'maxTokens' | 'keepReasoning' | 'omitEmptyHistoryThink' | 'backboneMax' | 'cwd'>,
): { priorItems: HistoryItem[]; priorTokens: number } {
  if (userStarts.length <= 1) return { priorItems: [], priorTokens: 0 }
  const countItems = (items: readonly HistoryItem[]) =>
    itemsTokens(items, opts.emptyThink, opts.maxTokens, opts.omitEmptyHistoryThink)
  const keepOpt = opts.keepReasoning ? { keepReasoning: true } : undefined

  const priorTurns: HistoryItem[][] = []
  for (let t = 0; t < userStarts.length - 1; t++) {
    const from = t === 0 ? 0 : userStarts[t]!
    const to = userStarts[t + 1]!
    priorTurns.push(foldCompletedTurnCompact(history, from, to, opts.cwd, keepOpt))
  }

  let priorTokens = priorTurns.reduce((sum, turn) => sum + countItems(turn), 0)
  const pass1ReasoningCap = opts.maxTokens !== undefined && opts.maxTokens > 0
    ? Math.min(PASS1_REASONING_MAX_TOKENS, opts.maxTokens)
    : PASS1_REASONING_MAX_TOKENS
  const pass1ReplyMaxTokens = opts.maxTokens !== undefined && opts.maxTokens > 0 ? opts.maxTokens : undefined

  // Pass 1: truncate older prior turns' assistant replies (and preserved reasoning via 60/40 token cap) first.
  for (let t = 0; t < priorTurns.length && priorTokens > opts.backboneMax; t++) {
    const turn = priorTurns[t]!
    let changed = false
    const nextTurn = turn.map(item => {
      if (item.kind !== 'assistant') return item
      const trimTextByChars = item.text.length > 200
      const trimTextByTokens = pass1ReplyMaxTokens !== undefined && countTokens(item.text) > pass1ReplyMaxTokens
      const trimText = trimTextByChars || trimTextByTokens
      const renderedReasoning = !opts.emptyThink && item.reasoning !== undefined
        ? formatHistoryThink(item.reasoning, opts.maxTokens)
        : undefined
      const trimReasoning = renderedReasoning !== undefined && countTokens(renderedReasoning) > pass1ReasoningCap
      if (!trimText && !trimReasoning) return item
      changed = true
      const nextText = !trimText
        ? item.text
        : trimTextByTokens && !trimTextByChars
          ? truncateTextToBudget(item.text, pass1ReplyMaxTokens!)
          : `${Array.from(item.text).slice(0, 180).join('').trimEnd()} ...(truncated)`
      return {
        ...item,
        ...(trimText ? { text: nextText } : {}),
        ...(trimReasoning ? { reasoning: formatHistoryThink(item.reasoning!, pass1ReasoningCap) } : {}),
      }
    })
    if (changed) {
      priorTokens += countItems(nextTurn) - countItems(turn)
      priorTurns[t] = nextTurn
    }
  }

  // Pass 2: drop oldest non-Turn-1 prior turns while preserving Turn 1 (`priorTurns[0]`).
  while (priorTurns.length > 1 && priorTokens > opts.backboneMax) {
    const [dropped] = priorTurns.splice(1, 1)
    if (dropped !== undefined) priorTokens -= countItems(dropped)
  }

  // Pass 3: if Turn 1 alone still exceeds backboneMax, strip its assistant reply and
  // cap its user text while ALWAYS preserving Turn 1's runtime-context note(s).
  if (priorTurns.length === 1 && priorTokens > opts.backboneMax) {
    const turn0 = priorTurns[0]!
    const runtimeNotes = turn0.filter(isRuntimeContextNote)
    let candidate: HistoryItem[] = turn0.filter(item => item.kind !== 'assistant')
    let candidateTok = countItems(candidate)
    if (candidateTok > opts.backboneMax) {
      const remainingForUser = Math.max(16, opts.backboneMax - countItems(runtimeNotes))
      const users = turn0.filter((item): item is Extract<HistoryItem, { kind: 'user' }> => item.kind === 'user')
      const perUserBudget = users.length > 0 ? Math.floor(remainingForUser / users.length) : remainingForUser
      candidate = turn0.flatMap<HistoryItem>(item => {
        if (isRuntimeContextNote(item)) return [item]
        if (item.kind === 'user') return [{ kind: 'user' as const, text: truncateTextToBudget(item.text, perUserBudget) }]
        return []
      })
      candidateTok = countItems(candidate)
    }
    priorTurns[0] = candidate
    priorTokens = candidateTok
  }

  return { priorItems: priorTurns.flat(), priorTokens }
}

function foldPriorTurns(
  history: readonly HistoryItem[],
  userStarts: readonly number[],
  opts: PriorFoldOpts,
): { priorItems: HistoryItem[]; priorTokens: number } {
  if (opts.immediatePriorFold) {
    return foldPriorTurnsCompact(history, userStarts, opts)
  }
  const countItems = (items: readonly HistoryItem[]) =>
    itemsTokens(items, opts.emptyThink, opts.maxTokens, opts.omitEmptyHistoryThink)
  const keepOpt = opts.keepReasoning ? { keepReasoning: true } : undefined
  const priorTurns: HistoryItem[][] = []
  if (opts.passive && userStarts.length > 1) {
    const rawTurns: HistoryItem[][] = []
    const foldedTurns: HistoryItem[][] = []
    for (let t = 0; t < userStarts.length - 1; t++) {
      const from = t === 0 ? 0 : userStarts[t]!
      const to = userStarts[t + 1]!
      rawTurns.push(history.slice(from, to))
      foldedTurns.push(foldCompletedTurn(history, from, to, keepOpt))
    }
    const activeRawTokens = countItems(history.slice(opts.turnStart))
    if (opts.minFoldTokens > 0) {
      for (const raw of rawTurns) priorTurns.push(raw)
      let totalPrior = priorTurns.reduce((sum, turn) => sum + countItems(turn), 0)
      for (let t = 0; t < priorTurns.length; t++) {
        if (opts.baseFixed + totalPrior + activeRawTokens < opts.minFoldTokens) break
        totalPrior += countItems(foldedTurns[t]!) - countItems(priorTurns[t]!)
        priorTurns[t] = foldedTurns[t]!
      }
      for (let t = 0; t < priorTurns.length && totalPrior > opts.backboneMax; t++) {
        if (priorTurns[t] === foldedTurns[t]) continue
        totalPrior += countItems(foldedTurns[t]!) - countItems(priorTurns[t]!)
        priorTurns[t] = foldedTurns[t]!
      }
    } else {
      for (const folded of foldedTurns) priorTurns.push(folded)
    }
  } else {
    for (let t = 0; t < userStarts.length - 1; t++) {
      const from = t === 0 ? 0 : userStarts[t]!
      const to = userStarts[t + 1]!
      priorTurns.push(foldCompletedTurn(history, from, to, keepOpt))
    }
  }

  let priorTokens = priorTurns.reduce((sum, turn) => sum + countItems(turn), 0)
  while (priorTurns.length > 0 && priorTokens > opts.backboneMax) {
    priorTokens -= countItems(priorTurns.shift()!)
  }
  return { priorItems: priorTurns.flat(), priorTokens }
}

/**
 * Pure context-folding plan over `history`. Produces the exact `HistoryItem[]`
 * sequence kept in the prompt, the `duplicateFrom` gate boundary, and whether
 * a new budget reminder triggered at the tail of this step.
 */
export function foldWorklist(history: readonly HistoryItem[], input: FoldWorklistInput): WorklistFoldResult {
  const emptyThink = input.historyEmptyThink ?? false
  const keepCompletedTurnReasoning = input.keepCompletedTurnReasoning === true
  const omitEmptyHistoryThink = input.omitEmptyHistoryThink === true
  const historyThinkMaxTokens = input.historyThinkMaxTokens !== undefined && input.historyThinkMaxTokens > 0
    ? input.historyThinkMaxTokens
    : undefined
  if (history.length === 0) {
    return { items: [], duplicateFrom: 0, promptTokens: input.systemTokens, foldedUnread: [] }
  }

  const userStarts: number[] = []
  for (let i = 0; i < history.length; i++) {
    if (history[i]!.kind === 'user') userStarts.push(i)
  }
  if (userStarts.length === 0) {
    const tok = input.systemTokens + itemsTokens(history, emptyThink, historyThinkMaxTokens, omitEmptyHistoryThink)
    return { items: [...history], duplicateFrom: 0, promptTokens: tok, foldedUnread: [] }
  }

  const passive = input.passive === true
  const legacyV1Passive = passive
    && input.inPlaceMask === undefined
    && input.immediatePriorFold === undefined
    && input.minFoldTokens !== undefined
    && input.minFoldTokens > 0
  const immediatePriorFold = input.immediatePriorFold ?? (passive && !legacyV1Passive)
  const inPlaceMask = input.inPlaceMask ?? (passive && !legacyV1Passive)
  const minFoldTokens = Math.max(0, input.minFoldTokens ?? 0)
  const turnStart = userStarts.length === 1 ? 0 : userStarts[userStarts.length - 1]!
  const backboneMax = input.backboneMaxTokens
    ?? (immediatePriorFold ? DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS : DEFAULT_BACKBONE_MAX_TOKENS)

  const reminderMode: PostToolReminderMode = input.postToolReminderMode ?? DEFAULT_POST_TOOL_REMINDER_MODE
  const baseReminderTok = reminderMode === 'current_turn' ? (input.reminderTokens ?? 0) : 0
  const includeFailureReminder = reminderMode === 'failure_only' || (reminderMode === 'current_turn' && baseReminderTok > 0)
  const framingTok = (input.reminderTokens ?? 0) > 0 || input.postToolReminderMode !== undefined
    ? countTokens(omitEmptyHistoryThink ? 'System: \n\nAssistant:' : 'System: \n\nAssistant: <think')
    : 0
  const baseFixed = input.systemTokens + framingTok

  const { priorItems, priorTokens } = foldPriorTurns(history, userStarts, {
    turnStart,
    emptyThink,
    keepReasoning: keepCompletedTurnReasoning,
    omitEmptyHistoryThink,
    ...(historyThinkMaxTokens === undefined ? {} : { maxTokens: historyThinkMaxTokens }),
    passive,
    immediatePriorFold,
    minFoldTokens,
    backboneMax,
    baseFixed,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
  })

  const pairs = collectPairs(history, turnStart, history.length)
  const baseOverhead = input.systemTokens + framingTok + priorTokens
  const hardCap = input.hardCapTokens !== undefined && input.hardCapTokens > 0
    ? input.hardCapTokens
    : (inPlaceMask
      ? input.budgetTokens + DEFAULT_AUTOFOLD_HARD_SLACK_TOKENS
      : input.budgetTokens + DEFAULT_WORKLIST_HARD_SLACK_TOKENS)
  const keepRecentCount = Math.max(
    0,
    input.keepRecentPairs ?? (inPlaceMask ? DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS : DEFAULT_KEEP_RECENT_PAIRS),
  )
  const exemptResultTokens = Math.max(
    0,
    input.exemptResultTokens ?? (inPlaceMask ? DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS : 0),
  )
  const keepInitialPlan = input.keepInitialPlan !== false
  const emitLiveNudge = input.emitLiveNudge !== false

  const reminderTokOfResult = (res: Extract<HistoryItem, { kind: 'result' }>): number => {
    if (res.ok) return baseReminderTok
    if (!includeFailureReminder) return 0
    return countTokens(`User: ${cleanChatText(toolFailureReminder(res.name, res.text, false, input.tools ?? []))}\n\n`)
  }

  const fullTok = new Array<number>(history.length).fill(0)
  const bareTok = new Array<number>(history.length).fill(0)
  const rawResultTok = new Array<number>(history.length).fill(0)
  for (let i = turnStart; i < history.length; i++) {
    const item = history[i]!
    if (item.kind === 'result') {
      rawResultTok[i] = countTokens(item.text)
      fullTok[i] = countTokens(historyItemPromptBytes(item, emptyThink, historyThinkMaxTokens, omitEmptyHistoryThink)) + reminderTokOfResult(item)
      bareTok[i] = fullTok[i]!
    } else {
      fullTok[i] = countTokens(historyItemPromptBytes(item, emptyThink, historyThinkMaxTokens, omitEmptyHistoryThink))
      bareTok[i] = (item.kind === 'call' || item.kind === 'assistant') && item.reasoning && !emptyThink
        ? countTokens(historyItemPromptBytes({ ...item, reasoning: undefined }, emptyThink, historyThinkMaxTokens, omitEmptyHistoryThink))
        : fullTok[i]!
    }
  }

  const epochTargetTokens = Math.max(
    0,
    input.epochTargetTokens ?? (inPlaceMask ? DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS : 0),
  )

  let finalWin: ActiveWindowResult
  const triggeredNudges: InternalNudge[] = []

  if (passive && inPlaceMask) {
    finalWin = buildInPlaceFoldWindow(history, turnStart, pairs, {
      baseOverhead,
      budgetTokens: input.budgetTokens,
      epochTargetTokens,
      hardCap,
      keepRecentCount,
      exemptResultTokens,
      emptyThink,
      ...(historyThinkMaxTokens === undefined ? {} : { historyThinkMaxTokens }),
      omitEmptyHistoryThink,
      pinUneditedRead: input.pinUneditedRead === true,
      cwd: input.cwd,
      fullTok,
      bareTok,
      rawResultTok,
      reminderTokOfResult,
    })
  } else {
    const windowOpts = {
      baseOverhead,
      budgetTokens: input.budgetTokens,
      hardCap,
      keepRecentCount,
      keepInitialPlan,
      emptyThink,
      emitLiveNudge,
      passive,
      pinUneditedRead: input.pinUneditedRead === true,
      cwd: input.cwd,
      fullTok,
      bareTok,
    }

    const activeCheckpoints = new Set<number>()
    const recordedByResult = input.recordedNudges !== undefined
      ? new Map(input.recordedNudges.map(n => [n.afterResultIndex, n.kind]))
      : undefined

    for (let k = 0; !passive && k < pairs.length; k++) {
      const pair = pairs[k]!
      const pairsSub = pairs.slice(0, k + 1)

      if (pair.notedUpdate) {
        if (minFoldTokens <= 0) {
          activeCheckpoints.add(pair.callIndex)
        } else {
          const winBeforeFold = buildActiveWindow(
            history, turnStart, pair.resultIndex + 1, pairsSub, triggeredNudges, activeCheckpoints, windowOpts,
          )
          if (winBeforeFold.totalTokens >= minFoldTokens) {
            activeCheckpoints.add(pair.callIndex)
          }
        }
      }

      if (recordedByResult !== undefined) {
        const kind = recordedByResult.get(pair.resultIndex)
        if (kind !== undefined) {
          triggeredNudges.push({ pairIndex: k, afterResultIndex: pair.resultIndex, kind })
        }
        continue
      }

      const isFinalStepOverride = input.forceNudge !== undefined && k === pairs.length - 1 && pair.resultIndex === history.length - 1
      if (isFinalStepOverride) {
        if (input.forceNudge) {
          const hasPlanAtK = pairsSub.some(p => p.ok && isWorklistTool(p.name))
          triggeredNudges.push({
            pairIndex: k,
            afterResultIndex: pair.resultIndex,
            kind: hasPlanAtK ? 'checkpoint' : 'init',
          })
        }
        continue
      }

      const winAtK = buildActiveWindow(
        history, turnStart, pair.resultIndex + 1, pairsSub, triggeredNudges, activeCheckpoints, windowOpts,
      )
      const lastCheckpointAtK = [...pairsSub].reverse().find(p => p.notedUpdate && activeCheckpoints.has(p.callIndex))
      const checkpointPairIdx = lastCheckpointAtK !== undefined ? pairsSub.indexOf(lastCheckpointAtK) : -1
      const searchAfter = lastCheckpointAtK !== undefined ? lastCheckpointAtK.resultIndex + 1 : turnStart
      const unfoldedWs = pairsSub.filter(p => p.callIndex >= searchAfter && !isWorklistTool(p.name)).length
      const hasPlanAtK = pairsSub.some(p => p.ok && isWorklistTool(p.name))
      const kind: WorklistNudgeKind = hasPlanAtK ? 'checkpoint' : 'init'
      const cooldown = kind === 'init' ? INIT_NUDGE_COOLDOWN_STEPS : CHECKPOINT_NUDGE_COOLDOWN_STEPS
      const prevSameKind = [...triggeredNudges].reverse().find(n => n.pairIndex > checkpointPairIdx && n.kind === kind)
      const onCooldown = prevSameKind !== undefined && (k - prevSameKind.pairIndex) < cooldown

      if (!onCooldown && unfoldedWs >= 1 && winAtK.totalTokens > input.budgetTokens) {
        triggeredNudges.push({ pairIndex: k, afterResultIndex: pair.resultIndex, kind })
      }
    }

    finalWin = passive && epochTargetTokens > 0 && epochTargetTokens < input.budgetTokens
      ? buildEpochJumpWindow(history, turnStart, pairs, triggeredNudges, activeCheckpoints, windowOpts, epochTargetTokens)
      : buildActiveWindow(history, turnStart, history.length, pairs, triggeredNudges, activeCheckpoints, windowOpts)
  }

  const recorded: RecordedWorklistNudge[] = triggeredNudges.map(({ afterResultIndex, kind }) => ({ afterResultIndex, kind }))
  const items = [...priorItems, ...finalWin.items]

  let foldEvent = finalWin.foldEvent
  if (foldEvent === undefined && immediatePriorFold && pairs.length === 0 && userStarts.length > 1) {
    const prevFrom = userStarts.length === 2 ? 0 : userStarts[userStarts.length - 2]!
    const prevSlice = history.slice(prevFrom, turnStart)
    const prevToolCount = prevSlice.filter(item => item.kind === 'call').length
    if (prevToolCount > 0) {
      const rawPrevTok = itemsTokens(prevSlice, emptyThink, historyThinkMaxTokens, omitEmptyHistoryThink)
      const foldedPrevTok = itemsTokens(
        foldCompletedTurnCompact(history, prevFrom, turnStart, input.cwd, keepCompletedTurnReasoning ? { keepReasoning: true } : undefined),
        emptyThink,
        historyThinkMaxTokens,
        omitEmptyHistoryThink,
      )
      const saved = rawPrevTok - foldedPrevTok
      if (saved >= 100) {
        foldEvent = {
          kind: 'prior-turn',
          beforeTokens: finalWin.totalTokens + saved,
          afterTokens: finalWin.totalTokens,
          foldedTools: prevToolCount,
        }
      }
    }
  }

  return {
    items,
    duplicateFrom: finalWin.duplicateFrom,
    promptTokens: finalWin.totalTokens,
    ...(finalWin.liveNudge !== undefined ? { nudge: finalWin.liveNudge } : {}),
    ...(recorded.length > 0 ? { nudges: recorded } : {}),
    ...(finalWin.checkpointAt !== undefined ? { checkpointAt: finalWin.checkpointAt } : {}),
    ...(finalWin.maskedCallIds !== undefined ? { maskedCallIds: finalWin.maskedCallIds } : {}),
    ...(foldEvent !== undefined ? { foldEvent } : {}),
    foldedUnread: foldedUnreadPaths(history, items, input.cwd),
  }
}

/** Build RWKV prompt entries (after System:) + TurnState gate boundary for `worklist` / `auto-fold` mode. */
export function worklistEntries(
  history: readonly HistoryItem[],
  options: WorklistEntryOptions,
): { entries: Entry[]; fold: WorklistFoldResult } {
  const effectiveMode: PostToolReminderMode | undefined = options.reminders === false
    ? 'none'
    : options.postToolReminderMode
  const reminderTokens = options.reminders === false || !options.postToolReminder || (effectiveMode ?? DEFAULT_POST_TOOL_REMINDER_MODE) !== 'current_turn'
    ? 0
    : countTokens(`User: ${cleanChatText(options.postToolReminder)}\n\n`)
  const fold = foldWorklist(history, {
    systemTokens: options.systemTokens,
    ...options.minFoldTokens === undefined ? {} : { minFoldTokens: options.minFoldTokens },
    budgetTokens: options.budgetTokens,
    ...options.hardCapTokens === undefined ? {} : { hardCapTokens: options.hardCapTokens },
    ...options.backboneMaxTokens === undefined ? {} : { backboneMaxTokens: options.backboneMaxTokens },
    ...options.keepRecentPairs === undefined ? {} : { keepRecentPairs: options.keepRecentPairs },
    ...options.keepInitialPlan === undefined ? {} : { keepInitialPlan: options.keepInitialPlan },
    reminderTokens,
    ...effectiveMode === undefined ? {} : { postToolReminderMode: effectiveMode },
    tools: options.tools,
    ...options.historyEmptyThink === undefined ? {} : { historyEmptyThink: options.historyEmptyThink },
    ...options.keepCompletedTurnReasoning === true ? { keepCompletedTurnReasoning: true } : {},
    ...options.historyThinkMaxTokens !== undefined && options.historyThinkMaxTokens > 0 ? { historyThinkMaxTokens: options.historyThinkMaxTokens } : {},
    ...options.omitEmptyHistoryThink === true ? { omitEmptyHistoryThink: true } : {},
    ...options.recordedNudges === undefined ? {} : { recordedNudges: options.recordedNudges },
    ...options.forceNudge === undefined ? {} : { forceNudge: options.forceNudge },
    ...options.passive === undefined ? {} : { passive: options.passive },
    ...options.epochTargetTokens === undefined ? {} : { epochTargetTokens: options.epochTargetTokens },
    ...options.pinUneditedRead === undefined ? {} : { pinUneditedRead: options.pinUneditedRead },
    ...options.immediatePriorFold === undefined ? {} : { immediatePriorFold: options.immediatePriorFold },
    ...options.inPlaceMask === undefined ? {} : { inPlaceMask: options.inPlaceMask },
    ...options.exemptResultTokens === undefined ? {} : { exemptResultTokens: options.exemptResultTokens },
    ...options.cwd === undefined ? {} : { cwd: options.cwd },
    emitLiveNudge: options.reminders !== false,
  })
  const entries = transcriptEntries(fold.items, options)
  return { entries, fold }
}
