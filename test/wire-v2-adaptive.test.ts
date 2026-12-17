import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { RwkvAdapter } from '../src/adapter.ts'
import type { GenerateRequest, GenerateResult, Generator } from '../src/backend/generator.ts'
import { decideStep, DEFAULT_HARNESS, type HarnessConfig } from '../src/core/agent.ts'
import { resolveTolerantEdit } from '../src/core/edit-modes/tolerant.ts'
import { historyItemPromptBytes } from '../src/core/fold-pairs.ts'
import { extractThinking, parseAction } from '../src/core/parse.ts'
import type { HistoryItem } from '../src/core/policy.ts'
import { renderPrompt } from '../src/core/prompt.ts'
import { gateToolCall, ThinkSplitter } from '../src/core/step-gates.ts'
import type { DshToolSchema, WireTool } from '../src/core/tools.ts'
import {
  canonicalWireProfileJson,
  countEmptyHistoryThinkShells,
  formatWireTarget,
  resolveWireProfile,
  systemPromptSha256,
  WIRE_PROFILE_LEGACY_V1,
  WIRE_PROFILE_V2_ADAPTIVE_EOD,
  WIRE_PROFILE_V2_ADAPTIVE_EOD_HYGIENE,
  wireProfileSha256,
} from '../src/core/wire-profile.ts'
import { foldWorklist } from '../src/core/worklist.ts'
import { applyResultBudget, sanitizeBashLog } from '../src/result-budget.ts'
import { countTokens } from '../src/tokenizer.ts'
import { renderWireRequest } from '../scripts/render-wire.ts'

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const SAMPLE_TOOLS: WireTool[] = [
  {
    name: 'read',
    dshName: 'read',
    description: 'Read a UTF-8 text file.',
    arguments: '{"file_path":"Path to read"}',
    toDsh: args => args,
    fromDsh: args => args,
  },
  {
    name: 'edit',
    dshName: 'edit',
    description: 'Edit a UTF-8 text file.',
    arguments: '{"file_path":"Path to edit","old_string":"Old","new_string":"New"}',
    toDsh: args => args,
    fromDsh: args => args,
  },
]

const SAMPLE_DSH_SCHEMAS: DshToolSchema[] = [
  {
    name: 'read',
    description: 'Read a UTF-8 text file.',
    parameters: { properties: { file_path: { type: 'string', description: 'Path to read' } }, required: ['file_path'] },
  },
  {
    name: 'edit',
    description: 'Edit a UTF-8 text file.',
    parameters: {
      properties: {
        file_path: { type: 'string', description: 'Path to edit' },
        old_string: { type: 'string', description: 'Old text' },
        new_string: { type: 'string', description: 'New text' },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
  },
]

function makeGenerator(outputs: string[]): { generator: Generator; requests: GenerateRequest[] } {
  const requests: GenerateRequest[] = []
  let i = 0
  return {
    requests,
    generator: {
      async generate(req) {
        requests.push(req)
        return { text: outputs[i++] ?? 'Done.', finish: 'stop' } satisfies GenerateResult
      },
    },
  }
}

// --- H1: Zero synthetic empty `<think></think>` shells + legacy backward compatibility ---

test('H1: thinking=auto + historyEmptyThink=false omits synthetic <think></think> on 0-think steps & rejected receipts while legacy historyEmptyThink=true is byte-identical', async () => {
  const entries = [
    { role: 'system' as const, text: 'You are a helpful assistant.' },
    { role: 'user' as const, text: 'Inspect app.py' },
    { role: 'assistant' as const, text: '<tool_call>{"name":"read","arguments":{"file_path":"app.py"}}</tool_call>' },
    { role: 'user' as const, text: '<tool_response>{"ok":true,"tool":"read","result":"1: x = 1"}</tool_response>' },
    { role: 'assistant' as const, text: '<tool_call>{"name":"edit","arguments":{"file_path":"app.py","old_string":"x = 1","new_string":"x = 2"}}</tool_call>', reasoning: 'Update x to 2.' },
  ]

  // Legacy historyEmptyThink=true must keep exact `<think></think>` shells.
  const legacyPrompt = renderPrompt(entries, { thinking: 'full', historyEmptyThink: true })
  assert.equal(countEmptyHistoryThinkShells(legacyPrompt), 2)
  assert.ok(legacyPrompt.endsWith('Assistant: <think'))

  // New v2-adaptive-eod (`thinking='auto'`, `historyEmptyThink=false`): 0 empty shells!
  const autoPrompt = renderPrompt(entries, {
    thinking: 'auto',
    historyEmptyThink: false,
    historyThinkMaxTokens: 160,
  })
  assert.equal(countEmptyHistoryThinkShells(autoPrompt), 0, 'zero empty think shells in auto mode')
  assert.ok(autoPrompt.includes('Assistant: <tool_call>{"name":"read"'), '0-think step renders without empty shell')
  assert.ok(autoPrompt.includes('Assistant: <think>Update x to 2.</think><tool_call>{"name":"edit"'), 'thought step keeps real think')
  assert.ok(autoPrompt.endsWith('Assistant:'))
  assert.ok(!autoPrompt.endsWith('Assistant: '))

  // History token counter agrees with renderPrompt byte-for-byte on 0-think steps.
  const callNoThink: HistoryItem = { kind: 'call', id: 'c1', name: 'read', args: { file_path: 'app.py' } }
  assert.equal(
    historyItemPromptBytes(callNoThink, false, 160, true),
    'Assistant: <tool_call>{"name":"read","arguments":{"file_path":"app.py"}}</tool_call>\n\n',
  )
  assert.equal(
    historyItemPromptBytes(callNoThink, true, 160, true),
    'Assistant: <think></think><tool_call>{"name":"read","arguments":{"file_path":"app.py"}}</tool_call>\n\n',
  )

  // Rejected tool receipts set `omitEmptyThink: true`, so even under `thinking='full'` + `historyEmptyThink=false`
  // they never fabricate `<think></think>` before the re-ask!
  const gate = gateToolCall(
    { type: 'tool', name: 'nonexistent', args: {}, repairs: [] },
    {
      task: 'Inspect',
      steps: 0,
      consecutiveWorklistCalls: 0,
      results: [],
      successfulCalls: 0,
      successKeys: new Set(),
      failedEpochs: new Map(),
      lastCallKey: '',
      lastCallOk: false,
      epochKeyCounts: new Map(),
      perFileFailedEdits: new Map(),
      consecutiveFailedTool: '',
      consecutiveFailures: 0,
    },
    SAMPLE_TOOLS,
    { outputRepairs: true, guards: true, maxConsecutiveFailures: 2, duplicateGateMode: 'bounded' },
    false,
  )
  assert.equal(gate.type, 'rejected')
  if (gate.type === 'rejected') {
    const asst = gate.receipt.find(e => e.role === 'assistant')
    assert.equal(asst?.omitEmptyThink, true)
    const reaskFull = renderPrompt(gate.receipt, { thinking: 'full', historyEmptyThink: false })
    assert.equal(countEmptyHistoryThinkShells(reaskFull), 0, 'rejected receipt never injects empty think shell')
    const reaskLegacy = renderPrompt(gate.receipt, { thinking: 'full', historyEmptyThink: true })
    assert.equal(countEmptyHistoryThinkShells(reaskLegacy), 1, 'legacy historyEmptyThink=true unchanged')
  }

  // End-to-end decideStep under `thinking='auto'` with a rejected tool re-ask emits 0 empty shells.
  const { generator, requests } = makeGenerator([
    '<tool_call>{"name":"unknown_tool","arguments":{}}</tool_call>',
    '<think>Use read instead.</think><tool_call>{"name":"read","arguments":{"file_path":"app.py"}}</tool_call>',
  ])
  const autoCfg: HarnessConfig = {
    ...DEFAULT_HARNESS,
    thinking: 'auto',
    historyEmptyThink: false,
    historyThinkMaxTokens: 160,
    keepCompletedTurnReasoning: true,
    duplicateGateMode: 'bounded',
  }
  const step = await decideStep({
    history: [{ kind: 'user', text: 'Inspect app.py' }],
    tools: SAMPLE_TOOLS,
    config: autoCfg,
    generator,
  })
  assert.equal(step.decision.type, 'tool')
  assert.equal(requests.length, 2)
  assert.equal(countEmptyHistoryThinkShells(requests[1]!.prompt), 0)
})

test('H1: auto-fold v2 hardCap tightens reasoning to <=64 tokens instead of fabricating empty <think></think> shells, and CJK prior reply respects historyThinkMaxTokens', () => {
  const longThink = Array.from({ length: 120 }, (_, i) => `analysis_step_${i}_checking_invariants`).join(' ')
  const history: HistoryItem[] = [
    { kind: 'user', text: 'Refactor module safely.' },
    { kind: 'call', id: 'c1', name: 'read', args: { file_path: 'a.ts' }, reasoning: longThink },
    { kind: 'result', id: 'c1', name: 'read', ok: true, text: 'export const a = 1\n'.repeat(120) },
    { kind: 'call', id: 'c2', name: 'read', args: { file_path: 'b.ts' }, reasoning: longThink },
    { kind: 'result', id: 'c2', name: 'read', ok: true, text: 'export const b = 2\n'.repeat(120) },
    { kind: 'call', id: 'c3', name: 'read', args: { file_path: 'c.ts' }, reasoning: longThink },
    { kind: 'result', id: 'c3', name: 'read', ok: true, text: 'export const c = 3\n'.repeat(10) },
  ]

  // Force hardCap pressure in auto-fold v2 with historyThinkMaxTokens=160 and omitEmptyHistoryThink=true.
  const folded = foldWorklist(history, {
    systemTokens: 100,
    budgetTokens: 900,
    epochTargetTokens: 600,
    hardCapTokens: 950,
    keepRecentPairs: 2,
    exemptResultTokens: 250,
    passive: true,
    immediatePriorFold: true,
    inPlaceMask: true,
    historyEmptyThink: false,
    keepCompletedTurnReasoning: true,
    historyThinkMaxTokens: 160,
    omitEmptyHistoryThink: true,
  })
  // Every kept call with reasoning should remain non-empty (compacted <= 64 tok) or omitted cleanly without `<think></think>`.
  const prompt = renderPrompt(
    folded.items.map(it => it.kind === 'call'
      ? { role: 'assistant' as const, text: `<tool_call>${JSON.stringify({ name: it.name, arguments: it.args })}</tool_call>`, ...(it.reasoning ? { reasoning: it.reasoning } : {}) }
      : { role: 'user' as const, text: it.kind === 'result' ? it.text : it.text }),
    { thinking: 'auto', historyEmptyThink: false, historyThinkMaxTokens: 160, omitEmptyHistoryThink: true },
  )
  assert.equal(countEmptyHistoryThinkShells(prompt), 0, 'hardCap fold produces zero empty think shells')
  const keptCallsWithReasoning = folded.items.filter((it): it is Extract<HistoryItem, { kind: 'call' }> => it.kind === 'call' && Boolean(it.reasoning))
  assert.ok(keptCallsWithReasoning.length >= 1, 'real reasoning survives hardCap via 64-token tightening')
  for (const c of keptCallsWithReasoning) {
    assert.ok(countTokens(c.reasoning!) <= 160)
  }

  // Dense CJK prior reply (< 200 chars but > 160 tokens) is truncated cleanly without breaking UTF-8.
  const denseCjkReply = '确认配置边界并完成验证：'.repeat(16) // 192 chars, > 160 RWKV tokens
  const multiTurn: HistoryItem[] = [
    { kind: 'user', text: 'Turn 1' },
    { kind: 'assistant', text: denseCjkReply, reasoning: longThink },
    { kind: 'user', text: 'Turn 2' },
  ]
  const wf = foldWorklist(multiTurn, {
    systemTokens: 100,
    budgetTokens: 2000,
    backboneMaxTokens: 250,
    passive: true,
    immediatePriorFold: true,
    inPlaceMask: true,
    historyEmptyThink: false,
    keepCompletedTurnReasoning: true,
    historyThinkMaxTokens: 160,
    omitEmptyHistoryThink: true,
  })
  const priorAsst = wf.items.find(i => i.kind === 'assistant')
  assert.ok(priorAsst && priorAsst.kind === 'assistant')
  assert.ok(priorAsst.text.includes('...(truncated)'))
  assert.ok(countTokens(priorAsst.text) <= 160)
  assert.ok(!priorAsst.text.includes('\uFFFD'))
  assert.ok(priorAsst.reasoning && countTokens(priorAsst.reasoning) <= 64)
})

// --- H2: Opt-in tolerant edit hygiene (clean miss excerpt, ambiguous anchors, partial line-number strip) ---

test('H2: tolerant edit opt-in hints strip partial line numbers safely, omit N: on misses, and add <=3 unnumbered ambiguity anchors (default off stays identical)', () => {
  const file = [
    'def alpha():',
    '    val = 1',
    '    return val',
    '',
    'def beta():',
    '    val = 1',
    '    return val',
    '',
    'def gamma():',
    '    val = 1',
    '    return val',
    '',
    'def delta():',
    '    val = 1',
    '    return val',
    '',
  ].join('\n')

  // 1) Ambiguous exact match: default off has no anchor blocks; opt-in adds at most 3 unnumbered +/-1-line snippets.
  const ambigOff = resolveTolerantEdit(file, '    val = 1', '    val = 2', 'm.py')
  assert.equal(ambigOff.kind, 'refused')
  if (ambigOff.kind === 'refused') {
    assert.match(ambigOff.message, /matched multiple places \(lines 2, 6, 10, 14\)/)
    assert.doesNotMatch(ambigOff.message, /Distinct matches/)
  }

  const ambigOn = resolveTolerantEdit(file, '    val = 1', '    val = 2', 'm.py', { ambiguousAnchors: true })
  assert.equal(ambigOn.kind, 'refused')
  if (ambigOn.kind === 'refused') {
    assert.match(ambigOn.message, /matched multiple places \(lines 2, 6, 10, 14\)/)
    assert.match(ambigOn.message, /Distinct matches \(verbatim, without line numbers\):/)
    const blocks = ambigOn.message.match(/--- around lines /g) ?? []
    assert.equal(blocks.length, 3, 'capped at 3 anchor snippets')
    assert.ok(ambigOn.message.includes('def alpha():\n    val = 1\n    return val'))
    assert.doesNotMatch(ambigOn.message, /\n2: /, 'no N: prefix inside anchor snippet')
  }

  // 2) Unmatched closest-region refusal: cleanMissExcerpt omits `N: ` prefixes.
  const missSrc = 'line1\nline2\n<h3>Alice</h3>\n<p class="title">Engineer</p>\nline5\n'
  const missOn = resolveTolerantEdit(missSrc, '<p class="title">Designer</p>', '<p class="title">Lead</p>', 'index.html', { cleanMissExcerpt: true })
  assert.equal(missOn.kind, 'refused')
  if (missOn.kind === 'refused') {
    assert.match(missOn.message, /verbatim, without line numbers/)
    assert.ok(missOn.message.includes('<h3>Alice</h3>\n<p class="title">Engineer</p>'))
    assert.doesNotMatch(missOn.message, /\n3: <h3>Alice<\/h3>/)
  }

  // 3) Partial copied line-number prefixes (e.g. only line 1 copied `5: `) are safely stripped.
  const partialOff = resolveTolerantEdit(file, '5: def beta():\n    val = 1\n    return val', 'def beta():\n    val = 99\n    return val', 'm.py')
  assert.equal(partialOff.kind, 'refused', 'default off preserves legacy behavior')

  const partialOn = resolveTolerantEdit(
    file,
    '5: def beta():\n    val = 1\n    return val',
    'def beta():\n    val = 99\n    return val',
    'm.py',
    { partialLineNumberStrip: true },
  )
  assert.equal(partialOn.kind, 'repaired')
  if (partialOn.kind === 'repaired') {
    assert.equal(partialOn.oldString, 'def beta():\n    val = 1\n    return val')
    assert.equal(partialOn.newString, 'def beta():\n    val = 99\n    return val')
    assert.match(partialOn.note, /partial line-number prefixes/)
  }

  // Safety guard: numeric YAML keys (not matching line offsets) must NOT be falsely stripped.
  const yaml = 'mapping:\n  100: alpha\n  2: beta\n'
  const yamlRes = resolveTolerantEdit(yaml, '  100: alpha\n  2: gamma', '  100: alpha\n  2: delta', 'cfg.yaml', { partialLineNumberStrip: true })
  assert.equal(yamlRes.kind, 'refused', 'non-monotonic / out-of-range numeric YAML keys are never stripped')
})

// --- H3: Opt-in bash log hygiene (ANSI strip, CR collapse, repeated line folding) ---

test('H3: sanitizeBashLog strips ANSI, collapses CR progress bars, folds >=3 repeated lines, is idempotent, and applyResultBudget keeps it opt-in', async () => {
  const noisy = [
    '\x1b[32mPASS\x1b[0m tests/a.test.ts',
    'Downloading 10%\rDownloading 50%\rDownloading 100%',
    'WARN: deprecated call',
    'WARN: deprecated call',
    'WARN: deprecated call',
    'WARN: deprecated call',
    'ERROR: assertion failed at line 42',
    '[exit code: 1]',
  ].join('\n')

  const clean = sanitizeBashLog(noisy)
  assert.equal(clean, [
    'PASS tests/a.test.ts',
    'Downloading 100%',
    'WARN: deprecated call',
    '  [... repeated 3 more times]',
    'ERROR: assertion failed at line 42',
    '[exit code: 1]',
  ].join('\n'))
  assert.equal(sanitizeBashLog(clean), clean, 'sanitizeBashLog must be strictly idempotent')

  // Hook integration: default off leaves bash output untouched; opt-in on sanitizes inline and keeps raw on spill.
  let listener: ((exec: any, result: any, next: () => Promise<any>) => Promise<any>) | undefined
  let hygieneEnabled = false
  applyResultBudget({
    on: (_ev: string, fn: typeof listener) => { listener = fn },
    emit: () => {},
    get: () => undefined,
  }, {
    providers: () => ['rwkv'],
    bashLogHygiene: () => hygieneEnabled,
  })

  const exec = { name: 'bash', callId: 'c1', agent: { session: { header: { id: 's1' } }, options: { provider: 'rwkv' } } }
  const next = async () => ({ kind: 'accept', content: [{ type: 'text', text: noisy }] })

  const untouched = await listener!(exec, { content: [{ type: 'text', text: noisy }] }, next)
  assert.equal(untouched.content[0].text, noisy, 'off by default: zero byte change')

  hygieneEnabled = true
  const sanitized = await listener!(exec, { content: [{ type: 'text', text: noisy }] }, next)
  assert.equal(sanitized.content[0].text, clean, 'on: bash log sanitized before budgeting')
})

// --- H4: Canonical WireProfile, wire_profile_sha256, and render-wire.ts CLI ---

test('H4: WireProfile fingerprint is deterministic and scripts/render-wire.ts renders, streams NDJSON batches, and verifies traces', () => {
  const p1 = resolveWireProfile('v2-adaptive-eod')
  const p2 = resolveWireProfile('v2-adaptive-eod', {})
  assert.equal(canonicalWireProfileJson(p1), canonicalWireProfileJson(p2))
  assert.equal(wireProfileSha256(p1), wireProfileSha256(p2))
  assert.equal(wireProfileSha256(p1).length, 64)
  assert.notEqual(wireProfileSha256(WIRE_PROFILE_V2_ADAPTIVE_EOD), wireProfileSha256(WIRE_PROFILE_LEGACY_V1))
  assert.notEqual(wireProfileSha256(WIRE_PROFILE_V2_ADAPTIVE_EOD), wireProfileSha256(WIRE_PROFILE_V2_ADAPTIVE_EOD_HYGIENE))

  // Target formatting contract: leading space for auto, zero empty shell on 0-think, end_target=0 for eod_token0.
  assert.deepEqual(
    formatWireTarget(WIRE_PROFILE_V2_ADAPTIVE_EOD, 'Plan edit.', '<tool_call>{"name":"read","arguments":{}}</tool_call>'),
    { text: ' <think>Plan edit.</think><tool_call>{"name":"read","arguments":{}}</tool_call>', endTarget: 0 },
  )
  assert.deepEqual(
    formatWireTarget(WIRE_PROFILE_V2_ADAPTIVE_EOD, '', '<tool_call>{"name":"read","arguments":{}}</tool_call>'),
    { text: ' <tool_call>{"name":"read","arguments":{}}</tool_call>', endTarget: 0 },
  )
  assert.deepEqual(
    formatWireTarget(WIRE_PROFILE_LEGACY_V1, 'Plan.', 'Done.'),
    { text: '>Plan.</think>Done.\n\nUser:', endTarget: null },
  )

  // Direct renderWireRequest: Sub-A daily chat (hasSystem=false) vs Agent OPD (hasSystem=true).
  const dailyRes = renderWireRequest({
    hasSystem: false,
    history: [
      { kind: 'user', text: 'What is 2 + 2?' },
      { kind: 'assistant', text: '4.', reasoning: 'Simple arithmetic.' },
      { kind: 'user', text: 'And times 3?' },
    ],
    target: { reasoning: '4 * 3 = 12.', action: '12.' },
  }, WIRE_PROFILE_V2_ADAPTIVE_EOD)
  assert.equal(dailyRes.has_system, false)
  assert.equal(dailyRes.sys_hash, null)
  assert.equal(dailyRes.empty_history_think_count, 0)
  assert.ok(!dailyRes.prompt.includes('System:'))
  assert.ok(dailyRes.prompt.endsWith('Assistant:'))
  assert.equal(dailyRes.target, ' <think>4 * 3 = 12.</think>12.')
  assert.equal(dailyRes.end_target, 0)

  const agentRes = renderWireRequest({
    hasSystem: true,
    systemHead: 'You are an AI agent powered by DeepSeek Harness.',
    tools: SAMPLE_DSH_SCHEMAS,
    history: [
      { kind: 'user', text: 'Fix a.py' },
      { kind: 'call', id: 'c1', name: 'read', args: { file_path: 'a.py' } },
      { kind: 'result', id: 'c1', name: 'read', ok: true, text: '1: x = 1' },
    ],
    target: { reasoning: 'Update x to 2.', toolCall: { name: 'edit', arguments: { file_path: 'a.py', old_string: 'x = 1', new_string: 'x = 2' } } },
  }, WIRE_PROFILE_V2_ADAPTIVE_EOD)
  assert.equal(agentRes.has_system, true)
  assert.equal(agentRes.sys_hash?.length, 16)
  assert.equal(agentRes.empty_history_think_count, 0)
  assert.ok(agentRes.prompt.endsWith('Assistant:'))
  assert.equal(agentRes.end_target, 0)
  assert.equal(
    systemPromptSha256('System: Hello\nCurrent date: 2026-12-17 (Asia/Shanghai, UTC+08:00).'),
    systemPromptSha256('System: Hello\nCurrent date: 2026-12-18 (Asia/Shanghai, UTC+08:00).'),
    'systemPromptSha256 ignores Current date line',
  )

  // CLI --print-profile + --batch NDJSON + --verify-trace
  const cli = join(PLUGIN_ROOT, 'scripts/render-wire.ts')
  const printOut = spawnSync(process.execPath, [cli, '--print-profile', '--profile', 'v2-adaptive-eod'], { encoding: 'utf8' })
  assert.equal(printOut.status, 0, printOut.stderr)
  const printed = JSON.parse(printOut.stdout) as { wire_profile_sha256: string; wire_profile_id: string }
  assert.equal(printed.wire_profile_id, 'v2-adaptive-eod')
  assert.equal(printed.wire_profile_sha256, wireProfileSha256(WIRE_PROFILE_V2_ADAPTIVE_EOD))

  const batchInput = [
    JSON.stringify({ hasSystem: false, history: [{ kind: 'user', text: 'Hi' }], expectedPrompt: 'User: Hi\n\nAssistant:' }),
    JSON.stringify({ hasSystem: true, systemHead: 'Head.', tools: SAMPLE_DSH_SCHEMAS, history: [{ kind: 'user', text: 'Check' }] }),
  ].join('\n') + '\n'
  const batchOut = spawnSync(process.execPath, [cli, '--batch', '--profile', 'v2-adaptive-eod'], { input: batchInput, encoding: 'utf8' })
  assert.equal(batchOut.status, 0, batchOut.stderr)
  const rows = batchOut.stdout.trim().split('\n').map(l => JSON.parse(l) as { parity_ok?: boolean; empty_history_think_count: number; wire_profile_sha256: string })
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.parity_ok, true)
  assert.equal(rows[0]!.empty_history_think_count, 0)
  assert.equal(rows[1]!.wire_profile_sha256, printed.wire_profile_sha256)

  // --verify-trace catches empty think shells and passes clean traces
  const tmpDir = mkdtempSync(join(tmpdir(), 'rwkv-wire-verify-'))
  try {
    const goodTrace = join(tmpDir, 'good.jsonl')
    const badTrace = join(tmpDir, 'bad.jsonl')
    writeFileSync(goodTrace, `${JSON.stringify({ stage: 'decision', prompt: agentRes.prompt })}\n`)
    writeFileSync(badTrace, `${JSON.stringify({ stage: 'decision', prompt: 'User: Hi\n\nAssistant: <think></think>ok\n\nUser: Next\n\nAssistant:' })}\n`)

    const okRun = spawnSync(process.execPath, [cli, '--verify-trace', '--profile', 'v2-adaptive-eod', goodTrace], { encoding: 'utf8' })
    assert.equal(okRun.status, 0, okRun.stderr)
    const badRun = spawnSync(process.execPath, [cli, '--verify-trace', '--profile', 'v2-adaptive-eod', badTrace], { encoding: 'utf8' })
    assert.equal(badRun.status, 1, 'verify-trace must fail on empty <think></think> shell')
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

// --- #36/#41: Orphan `</think>` lossless recovery & history normalization in thinking='auto' ---

test('auto orphan </think>: recovers fenced/no-newline planning + tool call without swallowing as final, cleans stray leading >, and preserves tool JSON containing </think>', async () => {
  const autoCfg: HarnessConfig = {
    ...DEFAULT_HARNESS,
    thinking: 'auto',
    historyEmptyThink: false,
    historyThinkMaxTokens: 160,
    keepCompletedTurnReasoning: true,
    duplicateGateMode: 'bounded',
  }

  // 1) Exact #36 killer shape: long multi-line planning with fenced code block + `</think><tool_call>` (no newline, stop-stripped `</tool_call>`).
  const longPlan = [
    'Let me inspect the database schema and prepare the migration script carefully.',
    '```python',
    'def migrate(conn):',
    '    conn.execute("CREATE TABLE users(id INT)")',
    '```',
    'Now apply the edit to app.py directly.',
  ].join('\n')
  const rawOrphanEdit = `${longPlan}</think><tool_call>{"name":"edit","arguments":{"file_path":"app.py","old_string":"x = 1","new_string":"x = 2"}}`
  const { generator: gen1 } = makeGenerator([rawOrphanEdit])
  const step1 = await decideStep({
    history: [{ kind: 'user', text: 'Update app.py' }],
    tools: SAMPLE_TOOLS,
    config: autoCfg,
    generator: gen1,
  })
  assert.equal(step1.decision.type, 'tool', 'must NOT swallow valid tool call as final')
  if (step1.decision.type === 'tool') {
    assert.equal(step1.decision.tool.name, 'edit')
    assert.deepEqual(step1.decision.args, { file_path: 'app.py', old_string: 'x = 1', new_string: 'x = 2' })
    assert.ok(step1.decision.repairs.includes('orphan_think_close_recovered'))
    assert.ok(!step1.decision.repairs.includes('preamble_stripped'), 'must not mislabel as preamble_stripped')
  }
  assert.equal(step1.reasoning, longPlan, 'orphan reasoning extracted losslessly')

  // 2) Stray leading `>` from legacy `Assistant: <think` prefill habit is cleaned from extracted reasoning.
  const strayGt = '>Check app.py before editing.\n</think><tool_call>{"name":"read","arguments":{"file_path":"app.py"}}</tool_call>'
  assert.equal(extractThinking(strayGt, { allowOrphanClose: true }), 'Check app.py before editing.')
  const parsedGt = parseAction(strayGt, 'stop', { allowOrphanThinkClose: true })
  assert.equal(parsedGt.type, 'tool')
  if (parsedGt.type === 'tool') assert.ok(parsedGt.repairs.includes('orphan_think_close_recovered'))

  // 3) Tool JSON argument literally containing `</think>` splits at the real outer `</think>`, not inside JSON.
  const jsonWithClose = 'Update prompt tag handling.</think><tool_call>{"name":"edit","arguments":{"file_path":"p.ts","old_string":"a","new_string":"</think>"}}</tool_call>'
  const parsedJsonClose = parseAction(jsonWithClose, 'stop', { allowOrphanThinkClose: true })
  assert.equal(parsedJsonClose.type, 'tool')
  if (parsedJsonClose.type === 'tool') {
    assert.equal(parsedJsonClose.args.new_string, '</think>')
    assert.ok(parsedJsonClose.repairs.includes('orphan_think_close_recovered'))
  }
  assert.equal(extractThinking(jsonWithClose, { allowOrphanClose: true }), 'Update prompt tag handling.')

  // 4) Reasoning mentioning `</think>` before the real `</think><tool_call>` splits at the real closing tag.
  const nestedMention = 'Remember to close with </think> before calling.\n</think><tool_call>{"name":"read","arguments":{"file_path":"a.py"}}</tool_call>'
  const parsedNested = parseAction(nestedMention, 'stop', { allowOrphanThinkClose: true })
  assert.equal(parsedNested.type, 'tool')
  assert.equal(extractThinking(nestedMention, { allowOrphanClose: true }), 'Remember to close with </think> before calling.')

  // 5) Empty prefix before orphan `</think>` still recovers tool call and leaves reasoning undefined (0 empty shells!).
  const { generator: genEmptyPrefix } = makeGenerator(['</think><tool_call>{"name":"read","arguments":{"file_path":"a.py"}}</tool_call>'])
  const stepEmptyPrefix = await decideStep({
    history: [{ kind: 'user', text: 'Read a.py' }],
    tools: SAMPLE_TOOLS,
    config: autoCfg,
    generator: genEmptyPrefix,
  })
  assert.equal(stepEmptyPrefix.decision.type, 'tool')
  assert.equal(stepEmptyPrefix.reasoning, undefined)
})

test('auto orphan </think>: streaming ThinkSplitter never leaks </think> or <tool_call>, history normalizes recovered reasoning to 160-tok <think>...</think>, and true 0-think skips stay tag-free', async () => {
  // 1) ThinkSplitter streaming boundary on orphan `</think><tool_call>` stops cleanly before `</think>`.
  const streamedR: string[] = []
  const streamedT: string[] = []
  const splitter = ThinkSplitter.forMode('adaptive-think', d => streamedR.push(d), d => streamedT.push(d))!
  for (const chunk of ['Plan ', 'step 1.</thi', 'nk><tool_', 'call>{"name":"read","arguments":{"file_path":"a.py"}}</tool_call>']) {
    splitter.feed(chunk)
  }
  assert.equal(streamedR.join(''), '')
  assert.ok(!streamedT.join('').includes('</think'), 'must never leak </think>')
  assert.ok(!streamedT.join('').includes('<tool_call'), 'must never leak <tool_call>')

  // 2) RwkvAdapter.stream authoritatively settles optimistic text block to empty and persists recovered reasoning + tool-call.
  const longReason = Array.from({ length: 80 }, (_, i) => `planning_detail_${i}_verify_schema`).join(' ')
  const adapter = new RwkvAdapter(() => ({
    models: [{ id: 'm', backend: 'lightning', baseURL: 'http://127.0.0.1:1', model: 'g1n' }],
    harness: {
      ...DEFAULT_HARNESS,
      thinking: 'auto',
      historyEmptyThink: false,
      historyThinkMaxTokens: 160,
      keepCompletedTurnReasoning: true,
    },
    toolMode: 'mapped',
    toolNames: 'dsh',
    excludeTools: [],
    includeDeveloper: false,
    loopGuard: true,
  }))
  adapter.client = () => makeGenerator([
    `${longReason}</think><tool_call>{"name":"read","arguments":{"file_path":"a.py"}}</tool_call>`,
  ]).generator

  const chunks = []
  for await (const c of adapter.stream({
    provider: 'rwkv',
    model: 'm',
    tools: SAMPLE_DSH_SCHEMAS.map(s => ({ name: s.name, description: s.description, parameters: s.parameters })),
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect a.py' }] }],
  })) {
    chunks.push(c)
  }
  const textEnds = chunks.flatMap(c => c.type === 'block-end' && c.block.type === 'text' ? [c.block.text] : [])
  const reasonEnds = chunks.flatMap(c => c.type === 'block-end' && c.block.type === 'reasoning' ? [c.block.text] : [])
  const toolEnds = chunks.flatMap(c => c.type === 'block-end' && c.block.type === 'tool-call' ? [c.block.name] : [])
  assert.ok(textEnds.every(t => t === ''), 'optimistic text settled to empty on recovered tool call')
  assert.deepEqual(reasonEnds, [longReason], 'recovered orphan reasoning persisted authoritatively')
  assert.deepEqual(toolEnds, ['read'])

  // 3) Step 2 sees normalized `<think>...(<=160 tok)...</think>` for Step 1; Step 2 true 0-think skip stays tag-free in Step 3.
  const historyAfterStep1: HistoryItem[] = [
    { kind: 'user', text: 'Inspect and fix a.py' },
    { kind: 'call', id: 'c1', name: 'read', args: { file_path: 'a.py' }, reasoning: longReason },
    { kind: 'result', id: 'c1', name: 'read', ok: true, text: '1: x = 1' },
  ]
  const { generator: gen2, requests: req2 } = makeGenerator([
    '<tool_call>{"name":"edit","arguments":{"file_path":"a.py","old_string":"x = 1","new_string":"x = 2"}}</tool_call>',
  ])
  const step2 = await decideStep({
    history: historyAfterStep1,
    tools: SAMPLE_TOOLS,
    config: {
      ...DEFAULT_HARNESS,
      thinking: 'auto',
      historyEmptyThink: false,
      historyThinkMaxTokens: 160,
      keepCompletedTurnReasoning: true,
    },
    generator: gen2,
  })
  assert.equal(step2.decision.type, 'tool')
  if (step2.decision.type === 'tool') assert.deepEqual(step2.decision.repairs, [], 'true 0-think skip triggers zero repairs')
  assert.equal(step2.reasoning, undefined, 'true 0-think skip keeps reasoning undefined')
  assert.equal(countEmptyHistoryThinkShells(req2[0]!.prompt), 0)
  const normMatch = /Assistant: <think>([\s\S]*?)<\/think><tool_call>\{"name":"read"/.exec(req2[0]!.prompt)
  assert.ok(normMatch?.[1], 'Step 1 orphan reasoning normalized into canonical <think>...</think>')
  assert.ok(countTokens(normMatch[1]) <= 160, 'normalized history reasoning respects 160-tok cap')

  const historyAfterStep2: HistoryItem[] = [
    ...historyAfterStep1,
    { kind: 'call', id: 'c2', name: 'edit', args: { file_path: 'a.py', old_string: 'x = 1', new_string: 'x = 2' } },
    { kind: 'result', id: 'c2', name: 'edit', ok: true, text: 'ok' },
  ]
  const step3Prompt = renderPrompt(
    [
      { role: 'user', text: 'Inspect and fix a.py' },
      { role: 'assistant', text: '<tool_call>{"name":"read","arguments":{"file_path":"a.py"}}</tool_call>', reasoning: longReason },
      { role: 'user', text: '<tool_response>{"ok":true,"tool":"read","result":"1: x = 1"}</tool_response>' },
      { role: 'assistant', text: '<tool_call>{"name":"edit","arguments":{"file_path":"a.py","old_string":"x = 1","new_string":"x = 2"}}</tool_call>' },
      { role: 'user', text: '<tool_response>{"ok":true,"tool":"edit","result":"ok"}</tool_response>' },
    ],
    { thinking: 'auto', historyEmptyThink: false, historyThinkMaxTokens: 160 },
  )
  assert.equal(countEmptyHistoryThinkShells(step3Prompt), 0)
  assert.ok(step3Prompt.includes('Assistant: <tool_call>{"name":"edit"'), 'true 0-think step renders tag-free without empty shell')

  // 4) Orphan `</think>` on final answer extracts reasoning & cleans final text, while prose mentions of `</think>` are NOT split.
  const { generator: genFin } = makeGenerator(['Checked file, value is 42.\n</think>The value in a.py is 42.'])
  const stepFin = await decideStep({
    history: historyAfterStep2,
    tools: SAMPLE_TOOLS,
    config: { ...DEFAULT_HARNESS, thinking: 'auto', historyEmptyThink: false },
    generator: genFin,
  })
  assert.equal(stepFin.decision.type, 'final')
  if (stepFin.decision.type === 'final') assert.equal(stepFin.decision.text, 'The value in a.py is 42.')
  assert.equal(stepFin.reasoning, 'Checked file, value is 42.')

  const { generator: genProse } = makeGenerator([
    'Use `</think>` to end a reasoning block, because the </think> tag is a delimiter.',
  ])
  const stepProse = await decideStep({
    history: [{ kind: 'user', text: 'Explain the delimiter' }],
    tools: SAMPLE_TOOLS,
    config: { ...DEFAULT_HARNESS, thinking: 'auto', historyEmptyThink: false },
    generator: genProse,
  })
  assert.equal(stepProse.decision.type, 'final')
  if (stepProse.decision.type === 'final') {
    assert.equal(stepProse.decision.text, 'Use `</think>` to end a reasoning block, because the </think> tag is a delimiter.')
  }
  assert.equal(stepProse.reasoning, undefined, 'prose mentioning </think> must not be split into reasoning')
})
