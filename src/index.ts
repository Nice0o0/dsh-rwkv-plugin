// DSH plugin: registers RWKV-7 G1 continuation models as an LLM provider.
// Select it for the main agent (agent-default-model) or for a delegation tool
// (tool-subagent agentOptions); see README.md and cordis.patch.yml.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { appendPluginRecord } from './session-records.ts'
import { RwkvAdapter, type AdapterSettings, type ModelConfig } from './adapter.ts'
import { DEFAULT_HARNESS, type PostToolReminderMode } from './core/agent.ts'
import {
  DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS,
  DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS,
  DEFAULT_COMPRESS_REQUEST,
  DEFAULT_RELAY_BUDGET_TOKENS,
  DEFAULT_RELAY_CARD_MAX_TOKENS,
  DEFAULT_WORKLIST_BUDGET_TOKENS,
  DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS,
  DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS,
  DEFAULT_WORKLIST_MIN_FOLD_TOKENS,
  resolveSampling,
  type EditMode,
  type HistoryMode,
} from './core/defaults.ts'
import { maxReadLinesForEditMode } from './core/edit-modes/index.ts'
import {
  DEFAULT_HISTORY_THINK_MAX_TOKENS,
  DEFAULT_KEEP_COMPLETED_TURN_REASONING,
  THINKING_MODES,
  type ThinkingMode,
} from './core/thinking.ts'
import type { ToolMode, ToolNames } from './core/tools.ts'
import { EditMissGuard } from './edit-modes/edit-miss-guard.ts'
import { setFoldedUnreadPaths } from './edit-modes/folded-read-guard.ts'
import { installEditModeHooks } from './edit-modes/index.ts'
import { applyResultBudget } from './result-budget.ts'
import { handleServerRoute, handleTraceRoute } from './routes.ts'
import { resolveHistoryModeConfig } from './session-setup.ts'
import { flushAndEvictSessionTrace, TraceLocation } from './traces.ts'

export const name = 'rwkv-llm'
export const inject = ['llm']

/** Plain field values; the plugin receives each one as a live reference. */
export interface Settings {
  models: ModelConfig[]
  thinking: ThinkingMode
  historyEmptyThink: boolean
  keepCompletedTurnReasoning: boolean
  historyThinkMaxTokens: number
  maxSteps: number
  maxConsecutiveFailures: number
  protocolRetries: number
  decisionMaxTokens: number
  answerMaxTokens: number
  sampling: {
    temperature: number
    topK: number
    topP: number
    presencePenalty: number
    frequencyPenalty: number
    penaltyDecay: number
  }
  taskContract: string
  toolMode: ToolMode
  toolNames: ToolNames
  excludeTools: string[]
  toolOverrides: Record<string, { description?: string, arguments?: Record<string, string> }>
  includeDeveloper: boolean
  currentDate: boolean
  timeZone: string
  loopGuard: boolean
  compressRequest: boolean
  outputRepairs: boolean
  editMissGuard: boolean
  tolerantEditHints: boolean
  bashLogHygiene: boolean
  guards: boolean
  duplicateGateMode: 'epoch' | 'bounded' | 'adjacent' | 'off'
  postToolReminderMode: PostToolReminderMode
  answerOpenerMode: 'default' | 'zh-only' | 'none'
  fallbackSummary: boolean
  editMode: EditMode
  historyMode: HistoryMode
  relayBudgetTokens: number
  relayCardMaxTokens: number
  worklistMinFoldTokens: number
  worklistBudgetTokens: number
  worklistKeepRecentPairs: number
  worklistEpochTargetTokens: number
  worklistExemptResultTokens: number
  worklistBackboneMaxTokens: number
  worklistHardCapTokens: number
  worklistImmediatePriorFold: boolean
  worklistInPlaceMask: boolean
  worklistPinUneditedRead: boolean
  recordTraces: boolean
  traceDir: string
  recordTokenLogprobs: boolean
  catalogPath: string
  routeEveryMessage: boolean
  routeOnTopicShift: boolean
  topicShiftThreshold: number
  refreshEveryMessages: number
  routerStateId: string
  routerAdapterId: string
}

/**
 * Every field but the provider routes is volatile: only volatile fields are
 * served to the Settings page (settings.describe skips plugins without any),
 * and the adapter reads them per request, so a save applies without a reload.
 */
export type Config = { providers: string[] } & { [K in keyof Settings]: Volatile<Settings[K]> }

const Model = z.object({
  id: z.string().required().description('Model id selected in DSH (provider/model route).'),
  name: z.string().description('Display name.'),
  backend: z.union(['lightning', 'irwkv']).required().description('lightning = rwkv_lightning CUDA /v1/batch/completions; irwkv = iRWKV /v1/completions.'),
  baseURL: z.string().required().description('Server root, e.g. http://100.64.0.5:8103 or https://api-7b.rwkvos.com.'),
  model: z.string().required().description('Upstream model id.'),
  apiKey: z.string().description('iRWKV bearer key or rwkv_lightning password.'),
  headers: z.dict(z.string()).description('Extra request headers (Cloudflare Access service token).'),
  contextWindow: z.natural().description('Context window advertised to DSH.'),
  stateId: z.string().description('rwkv_lightning: initial state id from /v1/state/upload; empty = zero state.'),
  adapterId: z.string().description('rwkv_lightning: adapter id for request-level adaptation; empty = no adapter.'),
  // Configs saved before 94b3734 carry `adapter: { id, file, serverPath }`;
  // schemastery passes unknown keys through, the adapter still reads
  // adapter.id, and the settings page rewrites it as adapterId on save.
  thinking: z.union([...THINKING_MODES]).description('Overrides the global wire for this model.'),
  historyEmptyThink: z.boolean().description('Overrides historyEmptyThink for this model.'),
})

/**
 * `DSH_RWKV_RECORD_LOGPROBS=1` turns token-logprob recording on when the plugin
 * config does not say anything about it (headless/eval runs that only set env).
 */
const RECORD_TOKEN_LOGPROBS_ENV = (process.env.DSH_RWKV_RECORD_LOGPROBS ?? '').trim().toLowerCase()
const DEFAULT_RECORD_TOKEN_LOGPROBS = RECORD_TOKEN_LOGPROBS_ENV === '1'
  || RECORD_TOKEN_LOGPROBS_ENV === 'true'
  || RECORD_TOKEN_LOGPROBS_ENV === 'yes'
  || RECORD_TOKEN_LOGPROBS_ENV === 'on'

// DSH clones volatile fields, then serializes the form again for the client.
// The second pass loses transform callbacks. Send only the declarative fields
// and keep resolveSampling on the host for profile writes and headless loads.
const SamplingFields = z.object({
  temperature: z.number().default(DEFAULT_HARNESS.sampling.temperature),
  topK: z.natural().default(DEFAULT_HARNESS.sampling.topK),
  topP: z.number().default(DEFAULT_HARNESS.sampling.topP),
  presencePenalty: z.number().default(DEFAULT_HARNESS.sampling.presencePenalty),
  frequencyPenalty: z.number().default(DEFAULT_HARNESS.sampling.frequencyPenalty),
  penaltyDecay: z.number().default(DEFAULT_HARNESS.sampling.penaltyDecay),
})
const samplingDescription = 'Partial override of the agent-fast sampling preset (T 0.35, topK 65536, topP 0.85, presence 0.5, frequency 0.2, decay 0.996). Omitted fields keep the preset value; invalid values (T <= 0, topP outside (0,1], ...) are rejected with a clear error. Applies to headless/eval --plugin-config JSON too.'
const SamplingConfig = z.transform(SamplingFields, resolveSampling).default({}).description(samplingDescription).volatile()
const SamplingForm = SamplingFields.description(samplingDescription).volatile()
Object.defineProperty(SamplingConfig, 'toJSON', { value: () => SamplingForm.toJSON() })

export const Config = z.object({
  providers: z.array(z.string()).default(['rwkv']).description('Provider routes this adapter serves.'),
  models: z.array(Model).default([]).volatile(),
  thinking: z.union([...THINKING_MODES]).default(DEFAULT_HARNESS.thinking)
    .description('full = agent-wire-think-v1.0 (prompt ends with "Assistant: <think"); auto = adaptive thinking on bare "Assistant:" (extracts/streams spontaneous <think> and guards unclosed thinks); empty = closed empty-think prefill ("Assistant: <think></think", 0-token thinking); off = agent-wire-v1.0 (bare "Assistant:", thinking forbidden).').volatile(),
  historyEmptyThink: z.boolean().default(DEFAULT_HARNESS.historyEmptyThink)
    .description('true (default): empty <think></think> before past assistant steps; false: keep past-step thinking in history.').volatile(),
  keepCompletedTurnReasoning: z.boolean().default(DEFAULT_KEEP_COMPLETED_TURN_REASONING)
    .description('Keep final assistant reasoning on completed prior turns across auto-fold boundaries (prevents empty <think></think> contagion at Turn 2+ when historyEmptyThink is false).').volatile(),
  historyThinkMaxTokens: z.natural().default(DEFAULT_HISTORY_THINK_MAX_TOKENS)
    .description('Deterministic RWKV World token cap (60% head + 40% tail, append-only) for past-step reasoning when historyEmptyThink is false (0 = unlimited; recommended: 144-160).').volatile(),
  maxSteps: z.natural().default(DEFAULT_HARNESS.maxSteps).description('Tool calls per user turn before the forced closeout.').volatile(),
  maxConsecutiveFailures: z.natural().default(DEFAULT_HARNESS.maxConsecutiveFailures).volatile(),
  protocolRetries: z.natural().default(DEFAULT_HARNESS.protocolRetries).volatile(),
  decisionMaxTokens: z.natural().default(DEFAULT_HARNESS.decisionMaxTokens).volatile(),
  answerMaxTokens: z.natural().default(DEFAULT_HARNESS.answerMaxTokens).volatile(),
  sampling: SamplingConfig,
  taskContract: z.string().default('').description('Appended to the RWKV system prompt as "Task-specific contract".').volatile(),
  toolMode: z.union(['mapped', 'passthrough']).default('mapped')
    .description('mapped: only DSH tools with an RWKV-trained counterpart (read/write/edit/glob/grep/bash/web); passthrough: all offered tools.').volatile(),
  toolNames: z.union(['dsh', 'trained']).default('dsh')
    .description('dsh: DSH tool names (read, glob, ...) and DSH\'s system prompt without the sections for tools the RWKV preset does not mount; trained: the agent-tool-v3 names (read_file, ...) and the Go-aligned prompt.').volatile(),
  excludeTools: z.array(z.string()).default([]).description('Tool names (DSH or RWKV) hidden from the model.').volatile(),
  toolOverrides: z.dict(z.object({ description: z.string(), arguments: z.dict(z.string()) })).default({})
    .description('Experiment only: replace tool descriptions / argument placeholders by tool name. Anything set here breaks parity with the training data.').volatile(),
  includeDeveloper: z.boolean().default(false).description('Show DSH developer/context messages to the model as user notes.').volatile(),
  currentDate: z.boolean().default(true)
    .description('End the system prompt with "Current date: YYYY-MM-DD (zone, UTC±hh:mm)." for this machine\'s time zone; DSH time-context readings are then left out of the history. Off: no date line; readings appear as "Current time: ..." notes.').volatile(),
  timeZone: z.string().default('')
    .description('IANA time zone for the date line (e.g. Asia/Shanghai). Empty: this machine\'s zone.').volatile(),
  loopGuard: z.boolean().default(true).description('Client-side repetition cut-off.').volatile(),
  compressRequest: z.boolean().default(DEFAULT_COMPRESS_REQUEST)
    .description('Compress rwkv_lightning /v1/batch/completions JSON bodies >= 4 KB with gzip (level 1); requires a gateway or backend supporting gzip request decompression.').volatile(),
  outputRepairs: z.boolean().default(DEFAULT_HARNESS.outputRepairs)
    .description('Fix near-miss output: parser repairs, tool name / argument aliases, scalar coercion, and DSH value repairs. Off: exact protocol form only, arguments reach DSH as written.').volatile(),
  editMissGuard: z.boolean().default(false)
    .description('Re-ask once for an unchanged failed old_string in tolerant mode. Requires guards and output repairs.').volatile(),
  tolerantEditHints: z.boolean().default(false)
    .description('Opt-in pre-loop tolerant edit hygiene: unnumbered closest-region excerpts on misses, up to 3 +/-1-line unnumbered anchor snippets on multi-match ambiguities, and safe partial line-number prefix stripping.').volatile(),
  bashLogHygiene: z.boolean().default(false)
    .description('Opt-in bash log hygiene: strip ANSI escapes, collapse CR progress overwrites, and fold >=3 consecutive identical lines before the 3000-token result budget.').volatile(),
  guards: z.boolean().default(DEFAULT_HARNESS.guards)
    .description('Harness interventions: format re-asks, duplicate / failure gates, over-budget think close, answer-stage re-asks and fallbacks. Off: the model\'s output stands.').volatile(),
  duplicateGateMode: z.union(['epoch', 'bounded', 'adjacent', 'off']).default('bounded')
    .description('Duplicate gate mode when guards is true: bounded (default), epoch, adjacent (only consecutive identical calls), or off.').volatile(),
  postToolReminderMode: z.union(['current_turn', 'failure_only', 'none']).default('current_turn')
    .description('Per-step post-tool reminder mode for the current turn: current_turn (default: ok + failure reminders), failure_only (omit ok reminder, keep failure reminder), or none (omit both in transcript; guards stay intact).').volatile(),
  answerOpenerMode: z.union(['default', 'zh-only', 'none']).default('zh-only')
    .description('Attempt-2 answer prefill mode: zh-only (default, avoids English opener collision), default, or none.').volatile(),
  fallbackSummary: z.boolean().default(false)
    .description('When answerStage fails, replace empty prose with "I looked up..." summary instead of salvaging reasoning/prose.').volatile(),
  editMode: z.union(['tolerant', 'line-edit', 'literal']).default('tolerant')
    .description('tolerant (default): recall-tolerant `edit` + syntax guard. line-edit: anchored batch `edit_lines` (`start_text` self-healing + atomic `edits[]` + <=200-line read cap). literal: exact `edit`.').volatile(),
  historyMode: z.union(['auto-fold', 'full', 'relay', 'worklist']).default('auto-fold')
    .description('auto-fold (default): immediate <=3.5k prior-turn compaction + 22.5k->15k batch in-place observation masking (<250 tok exempt, recent 3 pairs kept, 23.5k stage archive). full: renders the whole conversation. worklist: active `todo_plan` + `todo_update`. relay: model-written handoff cards.').volatile(),
  relayBudgetTokens: z.natural().default(DEFAULT_RELAY_BUDGET_TOKENS)
    .description('relay: exact RWKV token budget for the part of the leg that gets carded; the latest call/result pair is always kept.').volatile(),
  relayCardMaxTokens: z.natural().default(DEFAULT_RELAY_CARD_MAX_TOKENS)
    .description('relay: output cap of one handoff recap.').volatile(),
  worklistMinFoldTokens: z.natural().default(DEFAULT_WORKLIST_MIN_FOLD_TOKENS)
    .description('worklist: minimum RWKV prompt tokens (low watermark) before a noted `todo_update` folds earlier tool outputs.').volatile(),
  worklistBudgetTokens: z.natural().default(DEFAULT_WORKLIST_BUDGET_TOKENS)
    .description('auto-fold/worklist: total RWKV prompt token high watermark (22500 default in auto-fold v2).').volatile(),
  worklistKeepRecentPairs: z.natural().default(DEFAULT_AUTOFOLD_KEEP_RECENT_PAIRS)
    .description('auto-fold/worklist: recent workspace call/result pairs kept unmasked across a fold (3 default in auto-fold v2).').volatile(),
  worklistEpochTargetTokens: z.natural().default(DEFAULT_WORKLIST_EPOCH_TARGET_TOKENS)
    .description('auto-fold: low-watermark target tokens on batch fold (15000 default in auto-fold v2; 0 disables epoch jump).').volatile(),
  worklistExemptResultTokens: z.natural().default(DEFAULT_WORKLIST_EXEMPT_RESULT_TOKENS)
    .description('auto-fold: tool results shorter than this RWKV token count are exempt from in-place masking (250 default).').volatile(),
  worklistBackboneMaxTokens: z.natural().default(DEFAULT_AUTOFOLD_BACKBONE_MAX_TOKENS)
    .description('auto-fold/worklist: maximum RWKV tokens kept for completed prior turns (3500 default in auto-fold v2).').volatile(),
  worklistHardCapTokens: z.natural().default(0)
    .description('auto-fold/worklist: hard RWKV token safety ceiling (0 = auto: budgetTokens + 1000 = 23500 in auto-fold v2).').volatile(),
  worklistImmediatePriorFold: z.boolean().default(true)
    .description('auto-fold: immediately compact completed prior turns on turn boundary instead of waiting for minFoldTokens mid-turn.').volatile(),
  worklistInPlaceMask: z.boolean().default(true)
    .description('auto-fold: mask old tool results in-place while keeping assistant tool-call arguments untouched.').volatile(),
  worklistPinUneditedRead: z.boolean().default(false)
    .description('auto-fold/worklist: pin up to one latest unedited read (<= 2400 tokens) across a fold boundary when it fits inside budgetTokens.').volatile(),
  recordTraces: z.boolean().default(true)
    .description('Write RWKV traces (prompt bytes + raw output, outcome, repairs) to disk: rwkv-trace.jsonl next to each DSH session log, or traceDir. They are always kept in memory for the RWKV tab.').volatile(),
  traceDir: z.string().default('').description('Custom trace directory (<session>.jsonl per session); empty = next to the DSH session logs.').volatile(),
  recordTokenLogprobs: z.boolean().default(DEFAULT_RECORD_TOKEN_LOGPROBS)
    .description('Ask the backend for per-token sampling logprobs (non-streaming request) and record them on each generation trace for behavior logp / IS. Off (default): no logprobs are requested and traces are unchanged. DSH_RWKV_RECORD_LOGPROBS=1 sets the default when unset here.').volatile(),
  catalogPath: z.string().default('')
    .description('Optional path to a capability-card catalog JSON for per-request dynamic state/adapter mounting on rwkv_lightning / RWKV-Infer4CUDA. Empty (default) disables dynamic routing.').volatile(),
  routeEveryMessage: z.boolean().default(false)
    .description('Dynamic mounting: route on every user message instead of keeping the current capability across turns.').volatile(),
  routeOnTopicShift: z.boolean().default(true)
    .description('Dynamic mounting: re-route when a new user message shifts topic relative to the mounted capability.').volatile(),
  topicShiftThreshold: z.number().default(0.05)
    .description('Dynamic mounting: Jaccard bigram similarity threshold below which topic-shift re-routing triggers.').volatile(),
  refreshEveryMessages: z.natural().default(0)
    .description('Dynamic mounting: force a re-route after this many kept messages (0 = disabled).').volatile(),
  routerStateId: z.string().default('')
    .description('Dynamic mounting: optional state_id mounted during the routing generation itself; empty = bare base model.').volatile(),
  routerAdapterId: z.string().default('')
    .description('Dynamic mounting: optional adapter_id mounted during the routing generation itself; empty = bare base model.').volatile(),
})

function traceLocationOf(config: Config): TraceLocation {
  return new TraceLocation(config.traceDir.get())
}

const CONTEXT_FOLD_RECORD = 'plugin:rwkv-llm/context-fold'
const appendRecord = appendPluginRecord as unknown as (session: object, type: string, data: unknown) => unknown

function settingsOf(config: Config, ctx: Context): AdapterSettings {
  const editMode = config.editMode.get()
  const emitFold = (sessionId: string, fold: { readonly kind: string; readonly beforeTokens: number; readonly afterTokens: number; readonly foldedTools: number }) => {
    try {
      const sessions = (ctx as unknown as { get?(name: string): unknown }).get?.('sessions') as { get?(id: string): object | undefined } | undefined
      const session = sessions?.get?.(sessionId)
      if (session !== undefined) appendRecord(session, CONTEXT_FOLD_RECORD, fold)
    } catch {
      // Session log unavailable in minimal compositions: ignore cleanly.
    }
  }
  return {
    models: config.models.get(),
    harness: {
      thinking: config.thinking.get(),
      historyEmptyThink: config.historyEmptyThink.get(),
      keepCompletedTurnReasoning: config.keepCompletedTurnReasoning.get(),
      ...config.historyThinkMaxTokens.get() > 0 ? { historyThinkMaxTokens: config.historyThinkMaxTokens.get() } : {},
      maxSteps: config.maxSteps.get(),
      maxConsecutiveFailures: config.maxConsecutiveFailures.get(),
      protocolRetries: config.protocolRetries.get(),
      decisionMaxTokens: config.decisionMaxTokens.get(),
      answerMaxTokens: config.answerMaxTokens.get(),
      sampling: resolveSampling(config.sampling.get()),
      outputRepairs: config.outputRepairs.get(),
      guards: config.guards.get(),
      duplicateGateMode: config.duplicateGateMode.get(),
      postToolReminderMode: config.postToolReminderMode.get(),
      answerOpenerMode: config.answerOpenerMode.get(),
      fallbackSummary: config.fallbackSummary.get(),
      recordTokenLogprobs: config.recordTokenLogprobs.get(),
      ...config.taskContract.get() ? { taskContract: config.taskContract.get() } : {},
    },
    toolMode: config.toolMode.get(),
    toolNames: config.toolNames.get(),
    editMode,
    excludeTools: config.excludeTools.get(),
    ...Object.keys(config.toolOverrides.get()).length ? { toolOverrides: config.toolOverrides.get() } : {},
    includeDeveloper: config.includeDeveloper.get(),
    currentDate: config.currentDate.get(),
    ...config.timeZone.get() ? { timeZone: config.timeZone.get() } : {},
    loopGuard: config.loopGuard.get(),
    compressRequest: config.compressRequest.get(),
    ...resolveHistoryModeConfig({
      historyMode: config.historyMode.get(),
      relayBudgetTokens: config.relayBudgetTokens.get(),
      relayCardMaxTokens: config.relayCardMaxTokens.get(),
      worklistMinFoldTokens: config.worklistMinFoldTokens.get(),
      worklistBudgetTokens: config.worklistBudgetTokens.get(),
      worklistKeepRecentPairs: config.worklistKeepRecentPairs.get(),
      worklistEpochTargetTokens: config.worklistEpochTargetTokens.get(),
      worklistExemptResultTokens: config.worklistExemptResultTokens.get(),
      worklistBackboneMaxTokens: config.worklistBackboneMaxTokens.get(),
      worklistHardCapTokens: config.worklistHardCapTokens.get(),
      worklistImmediatePriorFold: config.worklistImmediatePriorFold.get(),
      worklistInPlaceMask: config.worklistInPlaceMask.get(),
      worklistPinUneditedRead: config.worklistPinUneditedRead.get(),
    }),
    ...config.recordTraces.get() ? { traces: traceLocationOf(config) } : {},
    ...config.catalogPath.get().trim() ? { catalogPath: config.catalogPath.get().trim() } : {},
    route: {
      everyMessage: config.routeEveryMessage.get(),
      onTopicShift: config.routeOnTopicShift.get(),
      topicShiftThreshold: config.topicShiftThreshold.get(),
      refreshEvery: config.refreshEveryMessages.get(),
    },
    ...(config.routerStateId.get().trim() || config.routerAdapterId.get().trim() ? {
      routerMount: {
        ...config.routerStateId.get().trim() ? { stateId: config.routerStateId.get().trim() } : {},
        ...config.routerAdapterId.get().trim() ? { adapterId: config.routerAdapterId.get().trim() } : {},
      },
    } : {}),
    onFoldEvent: emitFold,
    log: message => console.log(`[rwkv-llm] ${message}`),
  }
}

export function apply(ctx: Context, config: Config): void {
  // Fail at load time, not on the first request, when a profile or
  // --plugin-config JSON carries an unusable sampling override.
  const sampling = resolveSampling(config.sampling.get())
  console.log(
    `[rwkv-llm] sampling temperature=${sampling.temperature} topK=${sampling.topK} topP=${sampling.topP}`
    + ` presencePenalty=${sampling.presencePenalty} frequencyPenalty=${sampling.frequencyPenalty} penaltyDecay=${sampling.penaltyDecay}`
    + `${config.recordTokenLogprobs.get() ? ' recordTokenLogprobs=on' : ''}`,
  )
  const misses = new EditMissGuard(() => ctx.get('fs'))
  const missGuard = () => config.editMissGuard.get() && config.guards.get() && config.outputRepairs.get()
    && config.editMode.get() === 'tolerant' && config.duplicateGateMode.get() !== 'off' ? misses : undefined
  const adapter = new RwkvAdapter(() => ({ ...settingsOf(config, ctx), missGuard: missGuard() }))
  ctx.llm.registerAdapter(config.providers, adapter)
  ;(ctx as unknown as { provide: (service: string, value: unknown) => void }).provide(
    'rwkvSessionCleanup',
    async (sessionId: string): Promise<void> => {
      misses.clear(sessionId)
      adapter.clearSession(sessionId)
      setFoldedUnreadPaths(sessionId, [])
      await flushAndEvictSessionTrace(sessionId)
    },
  )
  // Long tool results in RWKV sessions: cut once when the tool runs, the rest saved to a file.
  applyResultBudget(ctx, {
    providers: () => config.providers,
    maxReadLines: () => maxReadLinesForEditMode(config.editMode.get()),
    bashLogHygiene: () => config.bashLogHygiene.get(),
    log: message => console.log(`[rwkv-llm] ${message}`),
  })
  // Edit-mode host hooks (`tolerant` / `literal` + live `editMode` sync).
  installEditModeHooks(ctx, {
    missGuard,
    providers: () => config.providers,
    editMode: () => config.editMode.get(),
    outputRepairs: () => config.outputRepairs.get(),
    guards: () => config.guards.get(),
    editHints: () => config.tolerantEditHints.get(),
  })
  // Server model list and state list / upload / delete for the settings page, behind the /api
  // bridge's authentication (client-connection runs this waterfall only for
  // admitted requests). Absent in compositions without a Web connection.
  const on = ctx.on as unknown as (
    event: string,
    listener: (request: IncomingMessage, response: ServerResponse, next: () => Promise<void>) => Promise<void>,
  ) => () => void
  on.call(ctx, 'connection/request', async (request, response, next) => {
    if (handleTraceRoute(request, response, () => ({ location: traceLocationOf(config), recording: config.recordTraces.get() }))) return
    if (!await handleServerRoute(request, response, { capabilitySummary: modelId => adapter.capabilitySummary(modelId) })) await next()
  })
}
