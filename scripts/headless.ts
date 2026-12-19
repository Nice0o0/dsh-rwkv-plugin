// One-shot headless run: RWKV as the root DSH agent, configured from flags
// instead of a hand-edited ~/.dsh profile. The entry eval harnesses call (the
// rwkv-agent-eval Harbor backend); stdout is DSH's `--json` event stream.
//
//   node scripts/headless.ts --backend irwkv --base-url http://host:8000 \
//     --model rwkv7-g1l-7.2b [--home DIR] [--max-steps 12] [--thinking full|auto|empty|off] \
//     [--state ID] [--adapter ID] [--no-empty-think] [--installed] [--trace-dir DIR] [--session-id ID] [--model-id ID] [--extra-patch FILE]
//     [--current-date [--time-zone ZONE]] [--native-edit] "task text"   (or `-` / stdin)
//
// Edit tool: the line-range `edit_lines` is mounted by default (src/line-edit.ts),
// and the RWKV catalog then hides the literal `edit`. --native-edit (or
// --no-line-edit) leaves it out for A/B runs with DSH's own edit.
//
// --installed: the plugin was added to --home's headless profile with
// `dsh plugin --profile headless add <dir>` (how a container runs it); only
// its config is patched. Otherwise the plugin is inserted by file path, which
// needs DSH to resolve its @deepseek-ai/* imports from a source checkout.
//
// DSH is located by, in order: --dsh "<command prefix>", $DSH_ROOT (a source
// checkout, run through tsx), then `dsh` on PATH (the npm @deepseek-ai/dsh).
// The task runs in the current directory.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveSampling } from '../src/core/defaults.ts'
import { DEFAULT_HISTORY_EMPTY_THINK, DEFAULT_THINKING, isThinkingMode, THINKING_MODES } from '../src/core/thinking.ts'
import { resolveWireProfile, wireProfileSha256, wireProfileToPluginConfig } from '../src/core/wire-profile.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    backend: { type: 'string', default: 'irwkv' },
    'base-url': { type: 'string' },
    model: { type: 'string' },
    state: { type: 'string' },
    adapter: { type: 'string' },
    'empty-think': { type: 'boolean' },
    thinking: { type: 'string' },
    'max-steps': { type: 'string', default: '30' },
    'context-window': { type: 'string', default: '32768' },
    home: { type: 'string' },
    dsh: { type: 'string' },
    installed: { type: 'boolean', default: false },
    'trace-dir': { type: 'string' },
    // Continue an earlier run's session (multi-turn evals: one process per user turn).
    'session-id': { type: 'string' },
    // Model id shown to the model (the persona says "powered by the <id> model").
    'model-id': { type: 'string', default: 'rwkv' },
    // YAML rows appended to the generated cordis.patch.yml (eval overlays: extra
    // plugins, web provider selection). Top-level list items, same indentation.
    'extra-patch': { type: 'string' },
    // File edit mode: 'tolerant' (default), 'line-edit', or 'literal'.
    'edit-mode': { type: 'string' },
    // Mount the edit_lines tool (src/line-edit.ts); kept for --edit-mode line-edit or explicit --line-edit.
    'line-edit': { type: 'boolean' },
    // Native literal edit without tolerance: an explicit opt-out for A/B runs.
    'native-edit': { type: 'boolean', default: false },
    // Context management mode: 'auto-fold' (default), 'full', 'worklist', or 'relay'.
    'history-mode': { type: 'string' },
    'worklist-min-fold': { type: 'string' },
    'worklist-budget': { type: 'string' },
    'worklist-epoch-target': { type: 'string' },
    'worklist-keep-recent': { type: 'string' },
    'worklist-exempt-tokens': { type: 'string' },
    'worklist-backbone-max': { type: 'string' },
    'worklist-hard-cap': { type: 'string' },
    // Mount the stateful worklist tools (src/todo.ts); shown to the model only when historyMode is 'worklist'.
    todo: { type: 'boolean', default: true },
    // System prompt ends with the current date (off: eval prompts match the training rows).
    'current-date': { type: 'boolean', default: false },
    // IANA zone for the date line and for DSH itself (TZ, so bash's `date` agrees).
    'time-zone': { type: 'string' },
    // Compress rwkv_lightning /v1/batch/completions payloads >= 4 KB with gzip (level 1).
    'compress-request': { type: 'boolean' },
    // Per-step post-tool reminder mode: 'current_turn' (default), 'failure_only', or 'none'.
    'post-tool-reminder-mode': { type: 'string' },
    // Experiment only: JSON object of extra rwkv-llm config keys (e.g. taskContract, toolOverrides).
    'plugin-config': { type: 'string' },
    // Named Wire Profile preset (e.g. 'v2-adaptive-eod', 'v2-adaptive-eod-hygiene', 'v1-legacy').
    'wire-profile': { type: 'string' },
    // Multi-session daemon plugin path/URL: disables one-shot runner and serves JSON-RPC on stdio.
    daemon: { type: 'string' },
  },
})
if (!values['base-url'] || !values.model) {
  console.error('usage: node scripts/headless.ts --backend irwkv|lightning --base-url URL --model ID [options] "task" | -')
  process.exit(2)
}

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// DSH command prefix, and whether it runs from source (then load src/ via tsx).
let command: string[]
let fromSource = false
if (values.dsh) {
  command = values.dsh.split(' ').filter(Boolean)
  fromSource = command.some(part => part.includes('tsx'))
} else if (process.env.DSH_ROOT) {
  const root = resolve(process.env.DSH_ROOT)
  const pnpmDir = join(root, 'node_modules/.pnpm')
  const tsxDir = readdirSync(pnpmDir).find(name => name.startsWith('tsx@'))
  if (!tsxDir) throw new Error(`tsx not found under ${pnpmDir}`)
  const tsx = join(pnpmDir, tsxDir, 'node_modules/tsx/dist/esm/index.mjs')
  command = ['node', '--import', pathToFileURL(tsx).href, join(root, 'apps/cli/src/bin.ts')]
  process.env.TSX_TSCONFIG_PATH = join(root, 'tsconfig.json')
  fromSource = true
} else {
  command = ['dsh']
}
const [bin, ...binArgs] = command
if (!bin) throw new Error('empty --dsh command')
const entry = fromSource ? join(pluginRoot, 'src/index.ts') : join(pluginRoot, 'lib/index.js')
if (!values.installed && !existsSync(entry)) throw new Error(`plugin entry missing: ${entry} (run npm run build?)`)
if (values.installed && !values.home) throw new Error('--installed needs --home (the DSH_HOME the plugin was added to)')

const home = resolve(values.home ?? mkdtempSync(join(tmpdir(), 'dsh-rwkv-home-')))
const profileDir = join(home, 'profiles/headless')
mkdirSync(profileDir, { recursive: true })
const json = JSON.stringify // YAML is a superset of JSON, so quote every scalar this way.
// One model, id --model-id (default `rwkv`); rows are written relative to the `models:` key.
const modelRows = [
  `- id: ${json(values['model-id'])}`,
  `  name: ${json(`RWKV · ${values.model}`)}`,
  `  backend: ${json(values.backend)}`,
  `  baseURL: ${json(values['base-url'])}`,
  `  model: ${json(values.model)}`,
  `  contextWindow: ${Number(values['context-window'])}`,
]
const profilePreset = values['wire-profile'] ? resolveWireProfile(values['wire-profile']) : undefined
const profileDefaults = profilePreset ? wireProfileToPluginConfig(profilePreset) : {}
const rawExtraPluginConfig = values['plugin-config'] ? JSON.parse(values['plugin-config']) as Record<string, unknown> : {}
const extraPluginConfig: Record<string, unknown> = { ...profileDefaults, ...rawExtraPluginConfig }
if (profilePreset !== undefined) {
  process.stderr.write(`[headless] wire profile=${profilePreset.id} sha256=${wireProfileSha256(profilePreset)}\n`)
}
const resolvedEmptyThink = values['empty-think']
  ?? (typeof extraPluginConfig.historyEmptyThink === 'boolean' ? extraPluginConfig.historyEmptyThink : DEFAULT_HISTORY_EMPTY_THINK)
modelRows.push(`  historyEmptyThink: ${resolvedEmptyThink}`)
if (values.state) modelRows.push(`  stateId: ${json(values.state)}`)
if (values.adapter) modelRows.push(`  adapterId: ${json(values.adapter)}`)
// Installed: patch the row the plugin's own bundle layer inserted (same id,
// whole config replaced). Not installed: insert the row ourselves.
const pluginRows = values.installed
  ? ['- id: rwkv-llm', '  config:']
  : ['- insert:', '    - id: rwkv-llm', `      name: ${json(pathToFileURL(entry).href)}`, '      config:']
const indent = values.installed ? '    ' : '        '
// Validate a sampling override here, before DSH starts, so a bad eval/collection
// JSON fails with a readable message instead of a failed run or silent defaults.
let resolvedSampling
if (extraPluginConfig.sampling !== undefined) {
  try {
    resolvedSampling = resolveSampling(extraPluginConfig.sampling as Record<string, unknown>)
  } catch (error) {
    // No stack trace: the eval launcher only needs the field-level message.
    process.stderr.write(`[headless] ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(2)
  }
}
if (resolvedSampling !== undefined) {
  process.stderr.write(
    `[headless] sampling override: temperature=${resolvedSampling.temperature} topK=${resolvedSampling.topK}`
    + ` topP=${resolvedSampling.topP} presencePenalty=${resolvedSampling.presencePenalty}`
    + ` frequencyPenalty=${resolvedSampling.frequencyPenalty} penaltyDecay=${resolvedSampling.penaltyDecay}\n`,
  )
}
const RECORD_LOGPROBS_ENV = /^(1|true|yes|on)$/i.test((process.env.DSH_RWKV_RECORD_LOGPROBS ?? '').trim())
const recordTokenLogprobs = typeof extraPluginConfig.recordTokenLogprobs === 'boolean'
  ? extraPluginConfig.recordTokenLogprobs
  : RECORD_LOGPROBS_ENV
if (recordTokenLogprobs) {
  process.stderr.write('[headless] recording per-token sampling logprobs (non-streaming completions)\n')
}
const resolvedThinking = values.thinking
  ?? (typeof extraPluginConfig.thinking === 'string' ? extraPluginConfig.thinking : undefined)
  ?? DEFAULT_THINKING
if (!isThinkingMode(resolvedThinking)) {
  throw new Error(`--thinking must be one of ${THINKING_MODES.join(', ')} (got ${String(resolvedThinking)})`)
}
const resolvedEditMode = values['edit-mode']
  ?? (typeof extraPluginConfig.editMode === 'string' ? extraPluginConfig.editMode : undefined)
  ?? (values['native-edit'] ? 'literal' : values['line-edit'] === true ? 'line-edit' : 'tolerant')
if (
  resolvedEditMode !== 'tolerant' &&
  resolvedEditMode !== 'line-edit' &&
  resolvedEditMode !== 'literal'
) {
  throw new Error(`--edit-mode must be tolerant, line-edit, or literal (got ${String(resolvedEditMode)})`)
}
const resolvedHistoryMode = values['history-mode']
  ?? (typeof extraPluginConfig.historyMode === 'string' ? extraPluginConfig.historyMode : undefined)
  ?? 'auto-fold'
if (resolvedHistoryMode !== 'auto-fold' && resolvedHistoryMode !== 'full' && resolvedHistoryMode !== 'worklist' && resolvedHistoryMode !== 'relay') {
  throw new Error(`--history-mode must be auto-fold, full, worklist, or relay (got ${String(resolvedHistoryMode)})`)
}
const resolvedMinFold = values['worklist-min-fold'] !== undefined
  ? Number(values['worklist-min-fold'])
  : typeof extraPluginConfig.worklistMinFoldTokens === 'number' ? extraPluginConfig.worklistMinFoldTokens : undefined
const resolvedBudget = values['worklist-budget'] !== undefined
  ? Number(values['worklist-budget'])
  : typeof extraPluginConfig.worklistBudgetTokens === 'number' ? extraPluginConfig.worklistBudgetTokens : undefined
const resolvedEpochTarget = values['worklist-epoch-target'] !== undefined
  ? Number(values['worklist-epoch-target'])
  : typeof extraPluginConfig.worklistEpochTargetTokens === 'number' ? extraPluginConfig.worklistEpochTargetTokens : undefined
const resolvedKeepRecent = values['worklist-keep-recent'] !== undefined
  ? Number(values['worklist-keep-recent'])
  : typeof extraPluginConfig.worklistKeepRecentPairs === 'number' ? extraPluginConfig.worklistKeepRecentPairs : undefined
const resolvedExemptTokens = values['worklist-exempt-tokens'] !== undefined
  ? Number(values['worklist-exempt-tokens'])
  : typeof extraPluginConfig.worklistExemptResultTokens === 'number' ? extraPluginConfig.worklistExemptResultTokens : undefined
const resolvedBackboneMax = values['worklist-backbone-max'] !== undefined
  ? Number(values['worklist-backbone-max'])
  : typeof extraPluginConfig.worklistBackboneMaxTokens === 'number' ? extraPluginConfig.worklistBackboneMaxTokens : undefined
const resolvedHardCap = values['worklist-hard-cap'] !== undefined
  ? Number(values['worklist-hard-cap'])
  : typeof extraPluginConfig.worklistHardCapTokens === 'number' ? extraPluginConfig.worklistHardCapTokens : undefined
const resolvedCompressRequest = values['compress-request'] !== undefined
  ? values['compress-request']
  : typeof extraPluginConfig.compressRequest === 'boolean' ? extraPluginConfig.compressRequest : undefined
const resolvedPostToolReminderMode = values['post-tool-reminder-mode']
  ?? extraPluginConfig.postToolReminderMode
if (
  resolvedPostToolReminderMode !== undefined
  && resolvedPostToolReminderMode !== 'current_turn'
  && resolvedPostToolReminderMode !== 'failure_only'
  && resolvedPostToolReminderMode !== 'none'
) {
  throw new Error(`--post-tool-reminder-mode must be current_turn, failure_only, or none (got ${String(resolvedPostToolReminderMode)})`)
}
if (resolvedMinFold !== undefined && (!Number.isInteger(resolvedMinFold) || resolvedMinFold < 0)) {
  throw new Error(`--worklist-min-fold must be a non-negative integer (got ${String(resolvedMinFold)})`)
}
if (resolvedBudget !== undefined && (!Number.isInteger(resolvedBudget) || resolvedBudget <= 0)) {
  throw new Error(`--worklist-budget must be a positive integer (got ${String(resolvedBudget)})`)
}
if (resolvedEpochTarget !== undefined && (!Number.isInteger(resolvedEpochTarget) || resolvedEpochTarget < 0)) {
  throw new Error(`--worklist-epoch-target must be a non-negative integer (got ${String(resolvedEpochTarget)})`)
}
if (resolvedKeepRecent !== undefined && (!Number.isInteger(resolvedKeepRecent) || resolvedKeepRecent < 0)) {
  throw new Error(`--worklist-keep-recent must be a non-negative integer (got ${String(resolvedKeepRecent)})`)
}
if (resolvedExemptTokens !== undefined && (!Number.isInteger(resolvedExemptTokens) || resolvedExemptTokens < 0)) {
  throw new Error(`--worklist-exempt-tokens must be a non-negative integer (got ${String(resolvedExemptTokens)})`)
}
if (resolvedBackboneMax !== undefined && (!Number.isInteger(resolvedBackboneMax) || resolvedBackboneMax <= 0)) {
  throw new Error(`--worklist-backbone-max must be a positive integer (got ${String(resolvedBackboneMax)})`)
}
if (resolvedHardCap !== undefined && (!Number.isInteger(resolvedHardCap) || resolvedHardCap < 0)) {
  throw new Error(`--worklist-hard-cap must be a non-negative integer (got ${String(resolvedHardCap)})`)
}

// Merge extraPluginConfig with resolved CLI overrides into a single object so
// no key can ever be emitted twice or disagree between top-level and model rows.
const pluginConfig: Record<string, unknown> = {}
for (const [key, value] of Object.entries(extraPluginConfig)) {
  if (key === 'providers' || key === 'models') continue
  pluginConfig[key] = value
}
pluginConfig.thinking = resolvedThinking
pluginConfig.historyEmptyThink = resolvedEmptyThink
pluginConfig.maxSteps = Number(values['max-steps'])
pluginConfig.currentDate = values['current-date']
pluginConfig.editMode = resolvedEditMode
pluginConfig.historyMode = resolvedHistoryMode
if (resolvedMinFold !== undefined) pluginConfig.worklistMinFoldTokens = resolvedMinFold
if (resolvedBudget !== undefined) pluginConfig.worklistBudgetTokens = resolvedBudget
if (resolvedEpochTarget !== undefined) pluginConfig.worklistEpochTargetTokens = resolvedEpochTarget
if (resolvedKeepRecent !== undefined) pluginConfig.worklistKeepRecentPairs = resolvedKeepRecent
if (resolvedExemptTokens !== undefined) pluginConfig.worklistExemptResultTokens = resolvedExemptTokens
if (resolvedBackboneMax !== undefined) pluginConfig.worklistBackboneMaxTokens = resolvedBackboneMax
if (resolvedHardCap !== undefined) pluginConfig.worklistHardCapTokens = resolvedHardCap
if (resolvedCompressRequest !== undefined) pluginConfig.compressRequest = resolvedCompressRequest
if (resolvedSampling !== undefined) pluginConfig.sampling = resolvedSampling
if (resolvedPostToolReminderMode !== undefined) pluginConfig.postToolReminderMode = resolvedPostToolReminderMode
if (values['time-zone']) pluginConfig.timeZone = values['time-zone']
if (values['trace-dir']) pluginConfig.traceDir = resolve(values['trace-dir'])

writeFileSync(join(profileDir, 'cordis.patch.yml'), [
  '# Generated by dsh-rwkv-plugin scripts/headless.ts; rewritten on every run.',
  ...pluginRows,
  `${indent}providers: [ rwkv ]`,
  ...Object.entries(pluginConfig).map(([key, value]) => `${indent}${key}: ${json(value)}`),
  `${indent}models:`,
  ...modelRows.map(row => `${indent}  ${row}`),
  ...(resolvedEditMode === 'line-edit'
    ? ['- insert:', '    - id: rwkv-edit-lines', `      name: ${json(values.installed
      ? 'dsh-rwkv-plugin/line-edit'
      : pathToFileURL(join(pluginRoot, fromSource ? 'src/line-edit.ts' : 'lib/line-edit.js')).href)}`]
    : []),
  ...(values.todo && resolvedHistoryMode === 'worklist'
    ? ['- insert:', '    - id: rwkv-todo', `      name: ${json(values.installed
      ? 'dsh-rwkv-plugin/todo'
      : pathToFileURL(join(pluginRoot, fromSource ? 'src/todo.ts' : 'lib/todo.js')).href)}`]
    : []),
  '- id: session-title-llm',
  '  disabled: true',
  // Older headless profiles have no agent-presets service, so the plugin's
  // preset and its rwkv_agent delegate tool cannot activate there; say so up front.
  ...(values.installed ? ['- id: preset-rwkv', '  disabled: true', '- id: tool-rwkv-agent', '  disabled: true'] : []),
  '- id: agent-default-model',
  "  name: '@deepseek-ai/dsh-agent-default-model'",
  '  config:',
  '    provider: rwkv',
  `    model: ${json(values['model-id'])}`,
  ...(values['extra-patch'] ? [readFileSync(resolve(values['extra-patch']), 'utf8').trimEnd()] : []),
  ...(values.daemon ? [
    '- id: headless-startup',
    '  disabled: true',
    '- id: headless-runner',
    '  disabled: true',
    '- insert:',
    '    - id: multi-session-daemon',
    `      name: ${json(values.daemon.includes('://') ? values.daemon : pathToFileURL(resolve(values.daemon)).href)}`,
  ] : []),
  '',
].join('\n'))

// Older DSH releases (npm 0.2.1-rc.5) have no --approval-policy flag.
let approval: string[] = []
if (!values.daemon) {
  const help = spawnSync(bin, [...binArgs, '--profile', 'headless', '--help'], {
    encoding: 'utf8', env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' },
  })
  approval = /--approval-policy/.test(help.stdout ?? '') ? ['--approval-policy', 'never'] : []
}

const task = positionals.join(' ')
const session = values['session-id'] ? ['--session-id', values['session-id']] : []
const args = values.daemon
  ? [...binArgs, '--profile', 'headless']
  : [...binArgs, '--profile', 'headless', '--json', ...approval, ...session, task === '' ? '-' : task]
const child = spawn(bin, args, {
  stdio: 'inherit',
  // Eval runs never report session content upstream, even on a feedback path.
  env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', ...values['time-zone'] ? { TZ: values['time-zone'] } : {} },
})
child.on('exit', code => process.exit(code ?? 1))
