// Single-source-of-truth Wire Prompt renderer & trace byte-parity verifier.
//
// Consumed by offline training compilers (e.g. `compile_rwkv_state_opd.py`) and
// pre-train CI gates so training packs and live `dsh-rwkv-plugin` inference share
// 100% identical prompt rendering, 60/40 token-capped history thinking, auto-fold v2,
// and deterministic `wire_profile_sha256` fingerprints.
//
// Usage:
//   # 1. Print canonical profile metadata & wire_profile_sha256
//   node scripts/render-wire.ts --print-profile [--profile v2-adaptive-eod] [--profile-json '{...}']
//
//   # 2. Render one JSON request from stdin (or --in FILE)
//   node scripts/render-wire.ts [--profile v2-adaptive-eod] [--in req.json]
//
//   # 3. Stream NDJSON batch (stdin JSONL -> stdout JSONL, one Node process for thousands of rows)
//   node scripts/render-wire.ts --batch [--profile v2-adaptive-eod]
//
//   # 4. Verify runtime trace files for zero empty-think shells & generation-point invariants
//   node scripts/render-wire.ts --verify-trace [--profile v2-adaptive-eod] trace1.jsonl [...]

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { dshSystemSections } from '../src/core/dsh-prompt.ts'
import {
  POST_TOOL_REMINDER,
  POST_TOOL_REMINDER_THINK,
  transcriptEntries,
  type HistoryItem,
} from '../src/core/policy.ts'
import {
  recordToolCall,
  renderPrompt,
  systemPrompt,
  type Entry,
} from '../src/core/prompt.ts'
import { THINKING_SPEC } from '../src/core/thinking.ts'
import { buildCatalog, type DshToolSchema } from '../src/core/tools.ts'
import {
  canonicalWireProfileJson,
  countEmptyHistoryThinkShells,
  formatWireTarget,
  resolveWireProfile,
  systemPromptSha256,
  wireProfileSha256,
  wireProfileToPluginConfig,
  type WireProfile,
} from '../src/core/wire-profile.ts'
import { worklistEntries } from '../src/core/worklist.ts'
import { buildExcludedTools, resolveHistoryModeConfig } from '../src/session-setup.ts'
import { countTokens } from '../src/tokenizer.ts'

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function gitShortHead(): string {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: PLUGIN_ROOT, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

export interface RenderWireRequest {
  /** Optional profile preset override for this row (`v2-adaptive-eod`, `v2-adaptive-eod-hygiene`, `v1-legacy`). */
  readonly profile?: string
  /** Optional partial profile field overrides. */
  readonly profileOverrides?: Partial<WireProfile>
  /** Set `false` for no-system rows such as `sub_a_daily` (omits `System:` block completely). */
  readonly hasSystem?: boolean
  /** Pre-rendered System body (without leading `System: `); takes precedence over `systemHead` + `tools`. */
  readonly systemText?: string
  /** Raw DSH system prompt (filtered via `dshSystemSections`) or already-filtered head. */
  readonly systemHead?: string
  /** Whether `systemHead` is raw DSH system prompt needing `dshSystemSections` filtering (default false). */
  readonly filterDshSystem?: boolean
  /** Optional `Current date: ...` line appended to the system prompt. */
  readonly dateLine?: string
  /** Optional `Task-specific contract` appended to the system prompt. */
  readonly taskContract?: string
  /** Offered DSH tool schemas (required when building `systemText` from `systemHead` or running `transcriptEntries`/`worklistEntries`). */
  readonly tools?: readonly DshToolSchema[]
  /** Structured history items (`user`, `note`, `assistant`, `call`, `result`). */
  readonly history?: readonly HistoryItem[]
  /** Low-level prebuilt prompt entries (alternative to `history`; bypasses `worklistEntries`). */
  readonly entries?: readonly Entry[]
  /** Optional session cwd for `auto-fold v2` path normalization. */
  readonly cwd?: string
  /** Optional supervised target to format according to `profile.thinking` and `profile.turnStopMode`. */
  readonly target?: {
    readonly reasoning?: string
    readonly action?: string
    readonly toolCall?: { readonly name: string; readonly arguments: Record<string, unknown> }
  }
  /** Optional reference prompt bytes to assert exact byte parity against (`byte_diff === 0`). */
  readonly expectedPrompt?: string
}

export interface RenderWireResponse {
  readonly prompt: string
  readonly prompt_tokens: number
  readonly target?: string
  readonly end_target?: 0 | null
  readonly wire_profile_id: string
  readonly wire_profile_sha256: string
  readonly sys_hash: string | null
  readonly has_system: boolean
  readonly plugin_commit: string
  readonly empty_history_think_count: number
  readonly folded_unread: readonly string[]
  readonly fold_event: unknown
  readonly parity_ok?: boolean
  readonly first_diff_offset?: number
}

const PLUGIN_COMMIT = gitShortHead()

function firstDiffOffset(a: string, b: string): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return i
  }
  return a.length === b.length ? -1 : len
}

export function renderWireRequest(
  req: RenderWireRequest,
  defaultProfile: WireProfile,
): RenderWireResponse {
  const profile = (req.profile !== undefined || req.profileOverrides !== undefined)
    ? resolveWireProfile(req.profile ?? defaultProfile.id, {
        ...(req.profile === undefined ? defaultProfile : {}),
        ...(req.profileOverrides ?? {}),
      })
    : defaultProfile

  const hasSystem = req.hasSystem !== false
  const historyCfg = resolveHistoryModeConfig({
    historyMode: profile.historyMode,
    worklistBudgetTokens: profile.worklistBudgetTokens,
    worklistEpochTargetTokens: profile.worklistEpochTargetTokens,
    worklistKeepRecentPairs: profile.worklistKeepRecentPairs,
    worklistExemptResultTokens: profile.worklistExemptResultTokens,
    worklistBackboneMaxTokens: profile.worklistBackboneMaxTokens,
    worklistHardCapTokens: profile.worklistHardCapTokens,
  })
  const exclude = buildExcludedTools({
    editMode: profile.editMode,
    worklist: historyCfg.worklist,
  })
  const catalog = buildCatalog(req.tools ?? [], { mode: 'mapped', names: 'dsh', exclude })
  const thinkSpec = THINKING_SPEC[profile.thinking]
  const reminder = thinkSpec.allowsThinkInReminder ? POST_TOOL_REMINDER_THINK : POST_TOOL_REMINDER

  let sysBody: string | undefined
  if (hasSystem) {
    if (req.systemText !== undefined) {
      sysBody = req.systemText.startsWith('System: ') ? req.systemText.slice('System: '.length) : req.systemText
    } else {
      const head = req.systemHead !== undefined
        ? (req.filterDshSystem === true ? dshSystemSections(req.systemHead) : req.systemHead)
        : undefined
      const worklistGuidance = historyCfg.worklist?.passive === true ? false : historyCfg.worklist?.systemGuidance
      sysBody = systemPrompt(
        catalog,
        profile.thinking,
        req.taskContract,
        head,
        req.dateLine,
        worklistGuidance === undefined ? undefined : { worklistGuidance },
      )
    }
  }

  let entries: Entry[]
  let foldedUnread: readonly string[] = []
  let foldEvent: unknown = null

  if (req.entries !== undefined) {
    entries = [...req.entries]
  } else {
    const history = req.history ?? []
    if (historyCfg.worklist !== undefined) {
      const { entries: wEntries, fold } = worklistEntries(history, {
        tools: catalog,
        postToolReminder: reminder,
        postToolReminderMode: profile.postToolReminderMode,
        systemTokens: sysBody !== undefined ? countTokens(sysBody) : 0,
        historyEmptyThink: profile.historyEmptyThink,
        keepCompletedTurnReasoning: profile.keepCompletedTurnReasoning,
        ...(profile.historyThinkMaxTokens > 0 ? { historyThinkMaxTokens: profile.historyThinkMaxTokens } : {}),
        ...(profile.omitEmptyHistoryThink ? { omitEmptyHistoryThink: true } : {}),
        ...(req.cwd !== undefined ? { cwd: req.cwd } : {}),
        ...historyCfg.worklist,
      })
      foldedUnread = fold.foldedUnread
      foldEvent = fold.foldEvent ?? null
      entries = sysBody !== undefined ? [{ role: 'system', text: sysBody }, ...wEntries] : wEntries
    } else {
      const tEntries = transcriptEntries(history, {
        tools: catalog,
        postToolReminder: reminder,
        postToolReminderMode: profile.postToolReminderMode,
      })
      entries = sysBody !== undefined ? [{ role: 'system', text: sysBody }, ...tEntries] : tEntries
    }
  }

  const prompt = renderPrompt(entries, {
    thinking: profile.thinking,
    historyEmptyThink: profile.historyEmptyThink,
    ...(profile.historyThinkMaxTokens > 0 ? { historyThinkMaxTokens: profile.historyThinkMaxTokens } : {}),
    omitEmptyHistoryThink: profile.omitEmptyHistoryThink,
  })

  let targetOut: { readonly text: string; readonly endTarget: 0 | null } | undefined
  if (req.target !== undefined) {
    const action = req.target.toolCall !== undefined
      ? recordToolCall(req.target.toolCall.name, req.target.toolCall.arguments)
      : (req.target.action ?? '')
    targetOut = formatWireTarget(profile, req.target.reasoning, action)
  }

  const diffAt = req.expectedPrompt !== undefined ? firstDiffOffset(prompt, req.expectedPrompt) : undefined

  return {
    prompt,
    prompt_tokens: countTokens(prompt),
    ...(targetOut !== undefined ? { target: targetOut.text, end_target: targetOut.endTarget } : {}),
    wire_profile_id: profile.id,
    wire_profile_sha256: wireProfileSha256(profile),
    sys_hash: sysBody !== undefined ? systemPromptSha256(sysBody) : null,
    has_system: hasSystem && sysBody !== undefined,
    plugin_commit: PLUGIN_COMMIT,
    empty_history_think_count: countEmptyHistoryThinkShells(prompt),
    folded_unread: foldedUnread,
    fold_event: foldEvent,
    ...(diffAt !== undefined ? { parity_ok: diffAt < 0, ...(diffAt >= 0 ? { first_diff_offset: diffAt } : {}) } : {}),
  }
}

function verifyTraces(paths: readonly string[], profile: WireProfile): { ok: boolean; checked: number; failures: string[] } {
  const expectedTail = profile.thinking === 'full'
    ? 'Assistant: <think'
    : profile.thinking === 'empty'
      ? 'Assistant: <think></think'
      : 'Assistant:'
  const failures: string[] = []
  let checked = 0
  for (const path of paths) {
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    lines.forEach((line, idx) => {
      let rec: { stage?: string; prompt?: string }
      try {
        rec = JSON.parse(line) as { stage?: string; prompt?: string }
      } catch {
        return
      }
      if ((rec.stage !== 'decision' && rec.stage !== 'answer') || typeof rec.prompt !== 'string') return
      checked++
      if (!rec.prompt.endsWith(expectedTail)) {
        failures.push(`${path}:${idx + 1}: prompt tail does not end with ${JSON.stringify(expectedTail)}`)
      }
      if (rec.prompt.endsWith('Assistant: ')) {
        failures.push(`${path}:${idx + 1}: forbidden trailing space after "Assistant:"`)
      }
      if (!profile.historyEmptyThink && profile.omitEmptyHistoryThink) {
        const emptyCount = countEmptyHistoryThinkShells(rec.prompt)
        if (emptyCount > 0) {
          failures.push(`${path}:${idx + 1}: found ${emptyCount} synthetic empty <think></think> shell(s)`)
        }
      }
    })
  }
  return { ok: failures.length === 0, checked, failures }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      profile: { type: 'string', default: 'v2-adaptive-eod' },
      'profile-json': { type: 'string' },
      'print-profile': { type: 'boolean', default: false },
      batch: { type: 'boolean', default: false },
      in: { type: 'string' },
      'verify-trace': { type: 'boolean', default: false },
    },
  })

  const overrides = values['profile-json']
    ? JSON.parse(values['profile-json']) as Partial<WireProfile>
    : undefined
  const profile = resolveWireProfile(values.profile, overrides)

  if (values['print-profile']) {
    process.stdout.write(`${JSON.stringify({
      wire_profile_id: profile.id,
      wire_profile_sha256: wireProfileSha256(profile),
      plugin_commit: PLUGIN_COMMIT,
      profile,
      canonical_json: canonicalWireProfileJson(profile),
      plugin_config: wireProfileToPluginConfig(profile),
    }, null, 2)}\n`)
    return
  }

  if (values['verify-trace']) {
    if (positionals.length === 0) {
      process.stderr.write('usage: node scripts/render-wire.ts --verify-trace [--profile ID] TRACE.jsonl [...]\n')
      process.exit(2)
    }
    const report = verifyTraces(positionals, profile)
    process.stdout.write(`${JSON.stringify({
      ...report,
      wire_profile_id: profile.id,
      wire_profile_sha256: wireProfileSha256(profile),
      plugin_commit: PLUGIN_COMMIT,
    }, null, 2)}\n`)
    if (!report.ok) process.exit(1)
    return
  }

  if (values.batch) {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of rl) {
      if (!line.trim()) continue
      const req = JSON.parse(line) as RenderWireRequest
      const res = renderWireRequest(req, profile)
      process.stdout.write(`${JSON.stringify(res)}\n`)
    }
    return
  }

  const raw = values.in
    ? readFileSync(values.in, 'utf8')
    : readFileSync(0, 'utf8')
  const req = JSON.parse(raw) as RenderWireRequest
  const res = renderWireRequest(req, profile)
  process.stdout.write(`${JSON.stringify(res)}\n`)
  if (res.parity_ok === false) process.exit(1)
}

const isEntrypoint = process.argv[1] !== undefined
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  await main()
}
