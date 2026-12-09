import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GenerateRequest, GenerateResult, Generator } from '../src/backend/generator.ts'
import { decideStep, DEFAULT_HARNESS, type HarnessConfig } from '../src/core/agent.ts'
import { FOLDED_OUTPUT_MARKER, foldCompletedTurnCompact, foldedUnreadPaths, maskResultInPlace } from '../src/core/fold-pairs.ts'
import { analyseHistory, analyzeTurn, POST_TOOL_REMINDER_THINK, type HistoryItem } from '../src/core/policy.ts'
import { renderPrompt, systemPrompt } from '../src/core/prompt.ts'
import { buildCatalog } from '../src/core/tools.ts'
import { foldWorklist, worklistEntries } from '../src/core/worklist.ts'
import { setFoldedUnreadPaths } from '../src/folded-read-guard.ts'
import { runtimeCwd } from '../src/paths.ts'
import { resolveHistoryModeConfig } from '../src/session-setup.ts'
import { countTokens } from '../src/tokenizer.ts'
import { applyTolerantEdit } from '../src/tolerant-edit.ts'

class ScriptedGenerator implements Generator {
  readonly prompts: string[] = []
  private readonly outputs: string[]

  constructor(outputs: string[]) {
    this.outputs = [...outputs]
  }

  generate(request: GenerateRequest): Promise<GenerateResult> {
    this.prompts.push(request.prompt)
    const next = this.outputs.shift()
    if (next === undefined) throw new Error('no scripted output left')
    return Promise.resolve({ text: next, finish: 'stop', completionTokens: 10 })
  }
}

const offeredTools = [
  { name: 'read', description: 'Read a file.', parameters: { properties: { file_path: { type: 'string' } } } },
  { name: 'write', description: 'Write a file.', parameters: { properties: { file_path: { type: 'string' }, content: { type: 'string' } } } },
  { name: 'edit', description: 'Edit a file.', parameters: { properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } } } },
  { name: 'grep', description: 'Search text.', parameters: { properties: { pattern: { type: 'string' }, path: { type: 'string' } } } },
  { name: 'bash', description: 'Run command.', parameters: { properties: { command: { type: 'string' } } } },
]

function makeLines(prefix: string, lines: number): string {
  return Array.from({ length: lines }, (_, i) => `${i + 1}: const ${prefix}_${i + 1} = "token_payload_value_${i + 1}";`).join('\n')
}

test('auto-fold v2 defaults: resolveHistoryModeConfig sets 22500->15000, prior<=3500, keep=3, exempt=250, hardCap=23500, in-place & immediate', () => {
  const resolved = resolveHistoryModeConfig({ historyMode: 'auto-fold' })
  assert.deepEqual(resolved.worklist, {
    passive: true,
    systemGuidance: false,
    immediatePriorFold: true,
    inPlaceMask: true,
    backboneMaxTokens: 3500,
    minFoldTokens: 0,
    budgetTokens: 22500,
    epochTargetTokens: 15000,
    keepRecentPairs: 3,
    exemptResultTokens: 250,
    hardCapTokens: 23500,
  })
})

test('Module 1: immediate prior-turn compaction (<= 3500 tok) preserves Turn 1 runtime-context cwd and emits [Modified files in this turn]', () => {
  const runtimeNote = 'Current working directory: "/app".\nCurrent DSH file policy: workspace-write.'
  const turn1History: HistoryItem[] = [
    { kind: 'user', text: 'Turn 1: fix handlers and add route.' },
    { kind: 'note', text: runtimeNote },
    { kind: 'call', id: 'c1', name: 'read', args: { file_path: '/app/src/handlers.py' }, reasoning: 'Read handlers.' },
    { kind: 'result', id: 'c1', name: 'read', ok: true, text: makeLines('handler', 80) },
    { kind: 'call', id: 'c2', name: 'edit', args: { file_path: '/app/src/handlers.py', old_string: 'a', new_string: 'b' } },
    { kind: 'result', id: 'c2', name: 'edit', ok: true, text: 'updated' },
    { kind: 'call', id: 'c3', name: 'write', args: { file_path: 'src/routes.py', content: 'route = 1\n' } },
    { kind: 'result', id: 'c3', name: 'write', ok: true, text: 'created' },
    { kind: 'call', id: 'c4', name: 'edit', args: { file_path: './src/handlers.py', old_string: 'b', new_string: 'c' } },
    { kind: 'result', id: 'c4', name: 'edit', ok: true, text: 'updated again' },
    { kind: 'assistant', text: 'Updated handlers.py and added routes.py.', reasoning: 'PAST_TURN_THINK' },
  ]

  // Immediate compaction at start of Turn 2 — even though total tokens are well below 8,000!
  const turn2Start: HistoryItem[] = [
    ...turn1History,
    { kind: 'user', text: 'Turn 2: now add healthcheck tests.' },
  ]
  const v2Cfg = resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!
  const folded = foldWorklist(turn2Start, {
    systemTokens: 900,
    historyEmptyThink: true,
    cwd: '/app',
    ...v2Cfg,
  })

  // Turn 1 tool call/result pairs are immediately dropped; runtime-context and modified-files note are preserved!
  assert.ok(!folded.items.some(item => item.kind === 'call' || item.kind === 'result'), 'prior-turn tool pairs immediately dropped')
  assert.equal(runtimeCwd(folded.items), '/app', 'Turn 1 runtime-context cwd note is preserved in Turn 2+')
  assert.ok(
    folded.items.some(item => item.kind === 'note' && item.text === '[Modified files in this turn: src/handlers.py, src/routes.py]'),
    'deduped clean relative paths in [Modified files in this turn]',
  )
  const a1 = folded.items.find(item => item.kind === 'assistant')
  assert.ok(a1 && a1.kind === 'assistant')
  assert.equal(a1.reasoning, undefined, 'past reasoning stripped on prior-turn assistant reply')
  // Turn 1 read/written files are marked foldedUnread in Turn 2 until re-read.
  assert.deepEqual([...folded.foldedUnread].sort(), ['/app/src/handlers.py', '/app/src/routes.py'])

  // Over-budget multi-turn (> 3500 backboneMaxTokens): truncates replies / drops oldest non-Turn-1 turns while ALWAYS keeping Turn 1 runtime-context!
  const longReply = 'Detailed summary sentence with verified test results and module explanations. '.repeat(90)
  const manyTurns: HistoryItem[] = [
    ...turn1History.slice(0, -1),
    { kind: 'assistant', text: longReply },
    { kind: 'user', text: `Turn 2 big request: ${'requirement detail '.repeat(260)}` },
    { kind: 'assistant', text: longReply },
    { kind: 'user', text: `Turn 3 big request: ${'requirement detail '.repeat(260)}` },
    { kind: 'assistant', text: longReply },
    { kind: 'user', text: `Turn 4 big request: ${'requirement detail '.repeat(260)}` },
    { kind: 'assistant', text: longReply },
    { kind: 'user', text: `Turn 5 big request: ${'requirement detail '.repeat(260)}` },
    { kind: 'assistant', text: longReply },
    { kind: 'user', text: 'Turn 6 active prompt.' },
  ]
  const capped = foldWorklist(manyTurns, {
    systemTokens: 900,
    historyEmptyThink: true,
    cwd: '/app',
    ...v2Cfg,
  })
  assert.equal(runtimeCwd(capped.items), '/app', 'Turn 1 runtime-context note survives <= 3500 backbone cap!')
  // Prior items are everything before the last user item ('Turn 6 active prompt.')
  const turn6Idx = capped.items.findIndex(item => item.kind === 'user' && item.text === 'Turn 6 active prompt.')
  assert.ok(turn6Idx > 0)
  const priorRenderedTok = capped.items
    .slice(0, turn6Idx)
    .reduce((sum, item) => sum + countTokens(`${item.kind === 'assistant' ? 'Assistant: <think></think>' : 'User: '}${'text' in item ? item.text : ''}\n\n`), 0)
  assert.ok(priorRenderedTok <= 3550, `expected prior turns <= ~3500 tokens, got ${priorRenderedTok}`)
})

test('Module 2: 22500 -> 15000 batch in-place masking, <250 tok exemption, keepRecentPairs=3 (no 2800 downgrade), and append-only prefix stability', async () => {
  const tools = buildCatalog(offeredTools, { mode: 'mapped', names: 'dsh' })
  const v2Cfg = resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!
  const harnessCfg: HarnessConfig = { ...DEFAULT_HARNESS, worklist: v2Cfg }

  // Construct 9 steps that cross 22,500 at p7 and jump down to <= 15,000:
  // p1 (big read ~4200 tok), p2 (short grep < 250 exempt!), p3 (big bash ~4200 tok, exit 1),
  // p4 (big read ~4200 tok), p4b (medium read ~2300 tok — stays unmasked once <=15000 reached!),
  // p5 (short edit < 250 exempt!),
  // p6 (~3500 tok), p7 (~3500 tok), p8 (~3500 tok) -> recent 3 pairs p6,p7,p8 (p7+p8 > 2800 tok!)
  const bigReadA = makeLines('modA', 220)
  const shortGrep = 'src/modA.ts:12: export function initA()\nsrc/modB.ts:44: initA()' // < 250 tokens
  const bigBashFail = `${makeLines('pytest_err', 220)}\n[exit code: 1]`
  const bigReadB = makeLines('modB', 220)
  const midReadKeep = makeLines('modMid', 120) // >= 250 tok, outside last 3, kept once <= 15000 is hit!
  const shortEdit = 'The file /app/src/modB.ts has been updated successfully.'
  const recentRead1 = makeLines('recent1', 180) // ~3500 tok
  const recentRead2 = makeLines('recent2', 180) // ~3500 tok (recent2 + recent3 > 2800 tok!)
  const recentRead3 = makeLines('recent3', 180) // ~3500 tok

  assert.ok(countTokens(shortGrep) < 250)
  assert.ok(countTokens(shortEdit) < 250)
  assert.ok(countTokens(midReadKeep) >= 250)
  assert.ok(countTokens(recentRead2) + countTokens(recentRead3) > 2800, 'recent tail exceeds legacy 2800 threshold')

  const baseHistory: HistoryItem[] = [
    { kind: 'user', text: 'Refactor modA/modB and fix failing tests.' },
    { kind: 'note', text: 'Current working directory: "/app".' },
    { kind: 'call', id: 'p1', name: 'read', args: { file_path: 'src/modA.ts' } },
    { kind: 'result', id: 'p1', name: 'read', ok: true, text: bigReadA },
    { kind: 'call', id: 'p2', name: 'grep', args: { pattern: 'initA', path: 'src' } },
    { kind: 'result', id: 'p2', name: 'grep', ok: true, text: shortGrep },
    { kind: 'call', id: 'p3', name: 'bash', args: { command: 'pytest -q' } },
    { kind: 'result', id: 'p3', name: 'bash', ok: true, text: bigBashFail },
    { kind: 'call', id: 'p4', name: 'read', args: { file_path: 'src/modB.ts' } },
    { kind: 'result', id: 'p4', name: 'read', ok: true, text: bigReadB },
    { kind: 'call', id: 'p4b', name: 'read', args: { file_path: 'src/modMid.ts' } },
    { kind: 'result', id: 'p4b', name: 'read', ok: true, text: midReadKeep },
    { kind: 'call', id: 'p5', name: 'edit', args: { file_path: 'src/modB.ts', old_string: 'OLD_CODE_KEEP', new_string: 'NEW_CODE_KEEP' } },
    { kind: 'result', id: 'p5', name: 'edit', ok: true, text: shortEdit },
    { kind: 'call', id: 'p6', name: 'read', args: { file_path: 'src/recent1.ts' } },
    { kind: 'result', id: 'p6', name: 'read', ok: true, text: recentRead1 },
    { kind: 'call', id: 'p7', name: 'read', args: { file_path: 'src/recent2.ts' } },
    { kind: 'result', id: 'p7', name: 'read', ok: true, text: recentRead2 },
    { kind: 'call', id: 'p8', name: 'read', args: { file_path: 'src/recent3.ts' } },
    { kind: 'result', id: 'p8', name: 'read', ok: true, text: recentRead3 },
  ]

  // At p7 (baseHistory without p8), raw tokens first cross 22,500 -> triggers batch in-place fold down to <= 15,000!
  const jumpHistory = baseHistory.slice(0, -2)
  const genJump = new ScriptedGenerator(['>Read recent3.</think><tool_call>{"name":"read","arguments":{"file_path":"src/recent3.ts"}}'])
  await decideStep({ history: jumpHistory, tools, config: harnessCfg, cwd: '/app', generator: genJump })
  const promptJump = genJump.prompts[0]!
  const promptJumpTokens = countTokens(promptJump)
  assert.ok(promptJumpTokens <= 15020, `expected batch jump down to <= ~15000 tokens, got ${promptJumpTokens}`)

  // No top ledger injected!
  assert.ok(!promptJump.includes('[Earlier workspace steps'), 'in-place mode does NOT emit top ledger')
  // Assistant tool calls stay 100% untouched in place!
  assert.ok(promptJump.includes('<tool_call>{"name":"read","arguments":{"file_path":"src/modA.ts"}}</tool_call>'), 'p1 call untouched in place')
  assert.ok(promptJump.includes('"old_string":"OLD_CODE_KEEP","new_string":"NEW_CODE_KEEP"'), 'p5 edit arguments untouched in place')
  // Old >=250-tok results masked in place with FOLDED_OUTPUT_MARKER + metadata!
  assert.ok(!promptJump.includes('modA_1 ='), 'p1 large read body omitted')
  assert.match(promptJump, /\[Old read output omitted \(src\/modA\.ts, 220 lines, \d+ tokens\); re-read if exact content is needed before edit\]/)
  assert.match(promptJump, /\[Old bash output omitted \(pytest -q, 221 lines, \d+ tokens\), exit 1; re-read if exact content is needed before edit\]/)
  // < 250-tok results (p2 grep, p5 edit) stay 100% unmasked!
  assert.ok(promptJump.includes(JSON.stringify(shortGrep)), '<250 tok grep output is exempt from masking')
  assert.ok(promptJump.includes(shortEdit), '<250 tok edit output is exempt from masking')
  // Recent 3 pairs at jump (p5, p6, p7) stay 100% unmasked!
  assert.ok(promptJump.includes('recent1_1 ='), 'recent1 kept unmasked at jump')
  assert.ok(promptJump.includes('recent2_1 ='), 'recent2 kept unmasked at jump')

  // Next step (p8) and step after (p9) stay between 15,000 and 22,500: prefixes MUST be 100% byte-for-byte append-only!
  const gen8 = new ScriptedGenerator(['>Check next.</think><tool_call>{"name":"read","arguments":{"file_path":"src/step9.ts"}}'])
  await decideStep({ history: baseHistory, tools, config: harnessCfg, cwd: '/app', generator: gen8 })
  const prompt8 = gen8.prompts[0]!
  const prefixJump = promptJump.slice(0, promptJump.length - 'Assistant: <think'.length)
  assert.ok(prompt8.startsWith(prefixJump), 'first step after jump (15k -> ~18.5k) is 100% byte-for-byte append-only!')
  // Recent 3 pairs in baseHistory (p6, p7, p8 > 2800 tok combined) are all unmasked!
  assert.ok(prompt8.includes('recent1_1 =') && prompt8.includes('recent2_1 =') && prompt8.includes('recent3_1 ='), 'all 3 recent pairs kept unmasked (no 2800 downgrade!)')

  // Next step (Step 9) adds ~2300 tokens (stays between 15,000 and 22,500): prompt prefix MUST be 100% byte-for-byte append-only!
  const step9History: HistoryItem[] = [
    ...baseHistory,
    { kind: 'call', id: 'p9', name: 'read', args: { file_path: 'src/step9.ts' } },
    { kind: 'result', id: 'p9', name: 'read', ok: true, text: makeLines('step9', 120) },
  ]
  const gen9 = new ScriptedGenerator(['>Done.</think>All verified.'])
  await decideStep({ history: step9History, tools, config: harnessCfg, cwd: '/app', generator: gen9 })
  const prompt9 = gen9.prompts[0]!
  const prefix8 = prompt8.slice(0, prompt8.length - 'Assistant: <think'.length)
  assert.ok(countTokens(prompt9) <= 22500)
  assert.ok(prompt9.startsWith(prefix8), 'steps between 15,000 and 22,500 are 100% byte-for-byte append-only!')
})

test('Per-result postToolReminder token accounting matches rendered RWKV prompt within 25 tokens across 18 in-place pairs', () => {
  const tools = buildCatalog(offeredTools, { mode: 'mapped', names: 'dsh' })
  const system = systemPrompt(tools, 'full', undefined, 'You are a coding agent powered by the rwkv model.')
  const v2Cfg = resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!

  const history: HistoryItem[] = [
    { kind: 'user', text: 'Check 18 files and commands.' },
    { kind: 'note', text: 'Current working directory: "/app".' },
  ]
  for (let i = 1; i <= 18; i++) {
    history.push({ kind: 'call', id: `c${i}`, name: i % 4 === 0 ? 'bash' : 'read', args: i % 4 === 0 ? { command: `cmd_${i}` } : { file_path: `src/f${i}.ts` } })
    history.push({
      kind: 'result',
      id: `c${i}`,
      name: i % 4 === 0 ? 'bash' : 'read',
      ok: i !== 8,
      text: i % 3 === 0 ? `short_output_${i}` : makeLines(`f${i}`, 65),
    })
  }

  const { entries, fold } = worklistEntries(history, {
    tools,
    postToolReminder: POST_TOOL_REMINDER_THINK,
    systemTokens: countTokens(system),
    historyEmptyThink: true,
    cwd: '/app',
    ...v2Cfg,
  })
  const rendered = renderPrompt([{ role: 'system', text: system }, ...entries], {
    thinking: 'full',
    historyEmptyThink: true,
  })
  const trueTokens = countTokens(rendered)
  const diff = Math.abs(fold.promptTokens - trueTokens)
  assert.ok(diff <= 25, `expected fold.promptTokens (${fold.promptTokens}) within 25 tokens of rendered prompt (${trueTokens}), diff=${diff}`)
})

test('Safety Couplings 1 & 2: in-place masked read blocks blind edit via foldedUnreadPaths AND allows re-read in policy.ts while short calls keep duplicate gate', async () => {
  const tools = buildCatalog(offeredTools, { mode: 'mapped', names: 'dsh' })
  const v2Cfg = resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!
  // Use scaled-down watermarks (budget 2600 -> target 1700) to test exact mechanics cleanly
  const compactV2 = { ...v2Cfg, budgetTokens: 2600, epochTargetTokens: 1700, hardCapTokens: 5000 }
  const config: HarnessConfig = { ...DEFAULT_HARNESS, worklist: compactV2 }

  const history: HistoryItem[] = [
    { kind: 'user', text: 'Update src/a.py.' },
    { kind: 'note', text: 'Current working directory: "/ws".' },
    { kind: 'call', id: 'r_a', name: 'read', args: { file_path: 'src/a.py' } },
    { kind: 'result', id: 'r_a', name: 'read', ok: true, text: makeLines('alpha', 65) }, // > 250 tok -> gets masked!
    { kind: 'call', id: 'g_short', name: 'grep', args: { pattern: 'alpha_1', path: 'src' } },
    { kind: 'result', id: 'g_short', name: 'grep', ok: true, text: 'src/a.py:1: alpha_1' }, // < 250 tok -> stays unmasked!
    { kind: 'call', id: 'r_b', name: 'read', args: { file_path: 'src/b.py' } },
    { kind: 'result', id: 'r_b', name: 'read', ok: true, text: makeLines('beta', 50) },
    { kind: 'call', id: 'r_c', name: 'read', args: { file_path: 'src/c.py' } },
    { kind: 'result', id: 'r_c', name: 'read', ok: true, text: makeLines('gamma', 50) },
    { kind: 'call', id: 'r_d', name: 'read', args: { file_path: 'src/d.py' } },
    { kind: 'result', id: 'r_d', name: 'read', ok: true, text: makeLines('delta', 50) },
  ]

  // 1. Direct maskResultInPlace + foldedUnreadPaths + analyseHistory check
  const maskedRes = maskResultInPlace(
    history[2] as Extract<HistoryItem, { kind: 'call' }>,
    history[3] as Extract<HistoryItem, { kind: 'result' }>,
  )
  assert.ok(maskedRes.text.startsWith(FOLDED_OUTPUT_MARKER))
  const manualFolded = [history[0]!, history[1]!, history[2]!, maskedRes, history[4]!, history[5]!]
  assert.deepEqual(foldedUnreadPaths(history.slice(0, 6), manualFolded, '/ws'), ['/ws/src/a.py'])
  const directState = analyseHistory(manualFolded)
  assert.equal([...directState.successKeys].some(k => k.startsWith('read\u0000')), false, 'in-place masked read is NOT in successKeys')
  assert.equal([...directState.successKeys].some(k => k.startsWith('grep\u0000')), true, 'unmasked <250-tok grep IS in successKeys')

  // 2. End-to-end decideStep: re-reading masked "src/a.py" succeeds on 1st generation (NOT duplicate-rejected!)
  const genReread = new ScriptedGenerator([
    '>Need exact lines of src/a.py after masking.</think><tool_call>{"name":"read","arguments":{"file_path":"src/a.py"}}',
  ])
  const stepReread = await decideStep({ history, tools, config, cwd: '/ws', sessionId: 'sess-v2-1', generator: genReread })
  assert.equal(stepReread.generations, 1, 're-reading in-place masked file is NOT rejected as duplicate')
  assert.equal(stepReread.decision.type, 'tool')
  assert.deepEqual(stepReread.foldedUnread, ['/ws/src/a.py'], 'src/a.py is in step.foldedUnread before re-read')

  // 3. End-to-end tolerant-edit folded-read-guard blocks blind edit on /ws/src/a.py!
  let editHook: ((exec: any, next: () => Promise<any>) => Promise<any>) | undefined
  applyTolerantEdit({
    on: (_ev: string, fn: typeof editHook) => { editHook = fn },
    emit: () => {},
    get: (name: string) => {
      if (name === 'fs') {
        return {
          resolve: async (p: string) => ({ displayPath: p }),
          readText: async () => 'const alpha_1 = 1\n',
          editText: async () => ({ version: 'v2', before: '', after: '' }),
          processPath: (t: { displayPath: string }) => `/ws/${t.displayPath}`,
        }
      }
      if (name === 'workingDirectory') return { ensure: async () => '/ws' }
      return undefined
    },
  }, {
    providers: () => ['rwkv'],
    enabled: () => true,
    outputRepairs: () => true,
    syntaxGuard: () => true,
    foldedReadGuard: () => true,
  })
  setFoldedUnreadPaths('sess-v2-1', stepReread.foldedUnread ?? [])
  const blindEditRes = await editHook!({
    name: 'edit',
    arguments: { file_path: 'src/a.py', old_string: 'alpha_1', new_string: 'alpha_2' },
    agent: { session: { header: { id: 'sess-v2-1' } }, options: { provider: 'rwkv' } },
  }, async () => ({ content: [{ type: 'text', text: 'ok' }], isError: false }))
  assert.equal(blindEditRes.isError, true, 'folded-read-guard blocks blind edit on in-place-masked file')
  assert.match(blindEditRes.content[0].text, /folded out of the active context window/)

  // 4. Meanwhile, repeating the UNMASKED <250-tok grep IS caught by the duplicate gate!
  const genDupGrep = new ScriptedGenerator([
    '>Repeat unmasked grep.</think><tool_call>{"name":"grep","arguments":{"pattern":"alpha_1","path":"src"}}',
    '>Now read src/a.py instead.</think><tool_call>{"name":"read","arguments":{"file_path":"src/a.py"}}',
  ])
  const stepDupGrep = await decideStep({ history, tools, config, cwd: '/ws', generator: genDupGrep })
  assert.equal(stepDupGrep.generations, 2, 'repeating unmasked <250-tok grep triggers duplicate retry')
  if (stepDupGrep.decision.type === 'tool') assert.equal(stepDupGrep.decision.tool.name, 'read')

  // 5. After re-reading src/a.py, foldedUnread clears!
  const afterRereadHistory: HistoryItem[] = [
    ...history,
    { kind: 'call', id: 'r_a2', name: 'read', args: { file_path: 'src/a.py' } },
    { kind: 'result', id: 'r_a2', name: 'read', ok: true, text: makeLines('alpha', 65) },
  ]
  const afterRereadFold = foldWorklist(afterRereadHistory, {
    systemTokens: 800,
    historyEmptyThink: true,
    cwd: '/ws',
    ...compactV2,
  })
  assert.ok(!afterRereadFold.foldedUnread.includes('/ws/src/a.py'), 're-reading src/a.py clears it from foldedUnread')
})

test('Module 2 Safety Valve: git-free 23,500 Stage Archive triggers when huge write calls exceed hardCap after masking all >=250 results', () => {
  const v2Cfg = resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!
  // Create 8 huge `write` calls whose `result` is tiny (<250 tok: "created") while `call.args.content` is ~3,400 RWKV tokens each!
  // Total unarchived tokens ~ 900 + 8 * 3450 = ~28,500 > 23,500 hardCap!
  const bigWriteBody = makeLines('generated_module', 260) // ~3,350 RWKV tokens inside Assistant call args!
  assert.ok(countTokens(bigWriteBody) > 3000)

  const history: HistoryItem[] = [
    { kind: 'user', text: 'Generate all 8 service modules.' },
    { kind: 'note', text: 'Current working directory: "/app".' },
  ]
  for (let i = 1; i <= 8; i++) {
    history.push({ kind: 'call', id: `w${i}`, name: 'write', args: { file_path: `/app/src/svc${i}.ts`, content: bigWriteBody } })
    history.push({ kind: 'result', id: `w${i}`, name: 'write', ok: true, text: `The file /app/src/svc${i}.ts has been created.` })
  }

  const folded = foldWorklist(history, {
    systemTokens: 900,
    reminderTokens: 43,
    historyEmptyThink: true,
    cwd: '/app',
    ...v2Cfg,
  })

  assert.ok(folded.promptTokens <= 23500, `expected Stage Archive to bring tokens <= 23500, got ${folded.promptTokens}`)
  assert.equal(runtimeCwd(folded.items), '/app', 'Turn 1 runtime-context cwd survives Stage Archive')
  const archiveNote = folded.items.find(
    (item): item is Extract<HistoryItem, { kind: 'note' }> => item.kind === 'note' && item.text.startsWith('[Stage archive'),
  )
  assert.ok(archiveNote, 'git-free [Stage archive ...] note is emitted')
  assert.match(
    archiveNote.text,
    /^\[Stage archive — earlier steps in this turn modified: src\/svc1\.ts(?:, src\/svc\d\.ts)*; \d+ steps archived\. Re-read any file before editing\.\]$/,
  )
  // Kept write calls NEVER have their content mutated!
  const keptWriteCalls = folded.items.filter((item): item is Extract<HistoryItem, { kind: 'call' }> => item.kind === 'call' && item.name === 'write')
  assert.ok(keptWriteCalls.length >= 1)
  for (const call of keptWriteCalls) {
    assert.equal(call.args.content, bigWriteBody, 'kept write call arguments are NEVER mutated')
  }
  // Archived write files are tracked in foldedUnread so editing them requires reading first!
  assert.ok(folded.foldedUnread.includes('/app/src/svc1.ts'))
})

test('web_fetch readable spill naming + fold & Stage Archive inline saved-output path preservation', async () => {
  const { applyResultBudget, webFetchSuggestedName } = await import('../src/result-budget.ts')
  const { formatStageArchiveNote, maskResultInPlace } = await import('../src/core/fold-pairs.ts')

  assert.equal(webFetchSuggestedName('https://peps.python.org/pep-0634/'), 'pep-0634.txt')
  assert.equal(webFetchSuggestedName('https://git-scm.com/docs/git-rebase.adoc'), 'git-rebase.adoc.txt')
  assert.equal(webFetchSuggestedName('https://example.com/docs/index'), 'docs-index.txt')
  assert.equal(webFetchSuggestedName(undefined), 'web_fetch.txt')

  // Short web_fetch is always spilled with readable slug; short bash is left untouched.
  const saved: Array<{ suggestedName: string; content: string }> = []
  let hook: ((exec: any, result: any, next: () => Promise<any>) => Promise<any>) | undefined
  applyResultBudget({
    on: (_ev: string, fn: typeof hook) => { hook = fn },
    emit: () => {},
    get: (name: string) => name === 'spillStore' ? {
      saveText: async (req: { suggestedName: string; content: string }) => {
        saved.push({ suggestedName: req.suggestedName, content: req.content })
        return { locator: `/tmp/dsh-spill/${req.suggestedName}`, retrievalHint: 'Use read or grep.' }
      },
    } : undefined,
  }, { providers: () => ['rwkv'], budget: 3000 })

  const agent = { session: { header: { id: 'sess-web-1' } }, options: { provider: 'rwkv' } }
  const wfRes = await hook!(
    { name: 'web_fetch', callId: 'c1', arguments: { url: 'https://peps.python.org/pep-0634/' }, agent },
    { content: [{ type: 'text', text: '# PEP 634\nStructural Pattern Matching' }] },
    async () => ({ kind: 'accept', content: [{ type: 'text', text: '# PEP 634\nStructural Pattern Matching' }] }),
  )
  assert.equal(saved.length, 1)
  assert.equal(saved[0]!.suggestedName, 'pep-0634.txt')
  const wfText = wfRes.content[0].text as string
  assert.ok(wfText.includes('Full formatted result stored at: /tmp/dsh-spill/pep-0634.txt.'))

  const bashRes = await hook!(
    { name: 'bash', callId: 'c2', arguments: { command: 'echo ok' }, agent },
    { content: [{ type: 'text', text: 'ok\n' }] },
    async () => ({ kind: 'accept', content: [{ type: 'text', text: 'ok\n' }] }),
  )
  assert.equal(saved.length, 1, 'short bash must NOT be spilled or numbered')
  assert.equal(bashRes.content[0].text, 'ok\n')

  // maskResultInPlace and formatStageArchiveNote both preserve the saved path.
  const call: Extract<HistoryItem, { kind: 'call' }> = {
    kind: 'call',
    id: 'c1',
    name: 'web_fetch',
    args: { url: 'https://peps.python.org/pep-0634/' },
  }
  const result: Extract<HistoryItem, { kind: 'result' }> = {
    kind: 'result',
    id: 'c1',
    name: 'web_fetch',
    ok: true,
    text: wfText,
  }
  const masked = maskResultInPlace(call, result, 1200)
  assert.ok(masked.text.includes('full output saved at: /tmp/dsh-spill/pep-0634.txt]'))
  const archiveNote = formatStageArchiveNote(
    [{ callIndex: 0, resultIndex: 1, name: 'web_fetch', ok: true, notedUpdate: false }],
    [call, result],
    '/app',
  )
  assert.ok(archiveNote.includes('saved outputs: https://peps.python.org/pep-0634/ -> /tmp/dsh-spill/pep-0634.txt'))

  // Cross-turn Module 1 compaction (`foldCompletedTurnCompact`) also preserves spilled paths into Turn 2+!
  const crossTurnItems = foldCompletedTurnCompact(
    [
      { kind: 'user', text: 'Fetch PEP 634.' },
      call,
      result,
      { kind: 'assistant', text: 'Fetched PEP 634 summary.' },
    ],
    0,
    4,
    '/app',
  )
  assert.ok(
    crossTurnItems.some(
      item => item.kind === 'note'
        && item.text === '[Saved outputs in this turn: https://peps.python.org/pep-0634/ -> /tmp/dsh-spill/pep-0634.txt]',
    ),
    'prior-turn compaction preserves spill locator note across turns',
  )
})

test('Same-batch WKV superposition hygiene: sweeps superseded reads, resolved file errors, and stale <250-tok edit windows without breaking active reads or prefix stability', async () => {
  const tools = buildCatalog(offeredTools, { mode: 'mapped', names: 'dsh' })

  const bigEarlyBash = makeLines('early_log', 65) // ~1250 tok -> masked chronologically in Pass 1 -> drops <= targetLow!
  const soleUneditedConfigRead = makeLines('live_config', 25) // ~480 tok -> stays unmasked (<= targetLow already reached)!
  const duplicateServerReadOld = makeLines('stale_server_v1', 25) // ~480 tok -> swept in Pass 2 because full re-read `r_srv_new` is in kept tail!
  const failedEditWindow = [
    'Your edit in src/server.py was NOT applied: old_string did not match.',
    ...Array.from({ length: 6 }, (_, i) => `${i + 10}: const failed_ctx_${i + 1} = ${i};`),
  ].join('\n') // < 250 tok failed-edit window -> swept in Pass 2 once resolved on server.py!
  const supersededEditWindow = [
    'Applied 1 edit to src/server.py.',
    ...Array.from({ length: 6 }, (_, i) => `${i + 1}: const mid_server_v2_${i + 1} = ${i};`),
  ].join('\n') // < 250 tok post-edit snippet -> swept in Pass 2 once superseded by e_srv2 / r_srv_new!
  const unsupersededOtherEdit = [
    'Applied 1 edit to src/other.py.',
    ...Array.from({ length: 6 }, (_, i) => `${i + 1}: const keep_other_${i + 1} = ${i};`),
  ].join('\n') // < 250 tok post-edit snippet on other.py -> NOT superseded, stays exempt!

  assert.ok(countTokens(failedEditWindow) < 250)
  assert.ok(countTokens(supersededEditWindow) < 250)
  assert.ok(countTokens(unsupersededOtherEdit) < 250)

  const history: HistoryItem[] = [
    { kind: 'user', text: 'Update server.py and other.py using config.py.' },
    { kind: 'call', id: 'b_early', name: 'bash', args: { command: 'pytest -q' } },
    { kind: 'result', id: 'b_early', name: 'bash', ok: true, text: bigEarlyBash },
    { kind: 'call', id: 'r_cfg', name: 'read', args: { file_path: 'src/config.py' } },
    { kind: 'result', id: 'r_cfg', name: 'read', ok: true, text: soleUneditedConfigRead },
    { kind: 'call', id: 'r_srv_old', name: 'read', args: { file_path: 'src/server.py' } },
    { kind: 'result', id: 'r_srv_old', name: 'read', ok: true, text: duplicateServerReadOld },
    { kind: 'call', id: 'e_fail', name: 'edit', args: { file_path: 'src/server.py', old_string: 'bad', new_string: 'fix' } },
    { kind: 'result', id: 'e_fail', name: 'edit', ok: false, text: failedEditWindow },
    { kind: 'call', id: 'e_srv1', name: 'edit', args: { file_path: 'src/server.py', old_string: 'v1', new_string: 'v2' } },
    { kind: 'result', id: 'e_srv1', name: 'edit', ok: true, text: supersededEditWindow },
    { kind: 'call', id: 'e_other', name: 'edit', args: { file_path: 'src/other.py', old_string: 'a', new_string: 'b' } },
    { kind: 'result', id: 'e_other', name: 'edit', ok: true, text: unsupersededOtherEdit },
    // Recent 3 pairs kept verbatim by keepRecentPairs=3:
    { kind: 'call', id: 'e_srv2', name: 'edit', args: { file_path: 'src/server.py', old_string: 'v2', new_string: 'v3' } },
    { kind: 'result', id: 'e_srv2', name: 'edit', ok: true, text: 'Applied 1 edit to src/server.py.' },
    { kind: 'call', id: 'r_srv_new', name: 'read', args: { file_path: 'src/server.py' } },
    { kind: 'result', id: 'r_srv_new', name: 'read', ok: true, text: makeLines('fresh_server_v3', 20) },
    { kind: 'call', id: 'b_ok', name: 'bash', args: { command: 'pytest -q tests/test_server.py' } },
    { kind: 'result', id: 'b_ok', name: 'bash', ok: true, text: makeLines('test_ok', 18) },
  ]

  // Measure exact unfolded prompt token count so Pass 1 needs ONLY `b_early` to drop <= epochTargetTokens.
  const genMeasure = new ScriptedGenerator(['>Done.</think>ok'])
  await decideStep({ history, tools, config: DEFAULT_HARNESS, cwd: '/ws', generator: genMeasure })
  const rawPromptTokens = countTokens(genMeasure.prompts[0]!)
  const v2Cfg = {
    ...resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!,
    budgetTokens: rawPromptTokens - 100,
    epochTargetTokens: rawPromptTokens - 900,
    hardCapTokens: rawPromptTokens + 2000,
  }
  const config: HarnessConfig = { ...DEFAULT_HARNESS, worklist: v2Cfg }

  const gen1 = new ScriptedGenerator(['>Run final check.</think><tool_call>{"name":"grep","arguments":{"pattern":"v3","path":"src"}}'])
  const step1 = await decideStep({ history, tools, config, cwd: '/ws', generator: gen1 })
  const prompt1 = gen1.prompts[0]!

  // 1) Sole unedited `src/config.py` read stays unmasked (<= targetLow was reached after masking b_early)!
  assert.ok(prompt1.includes('live_config_1'), 'sole unedited read of config.py stays verbatim')
  assert.deepEqual(step1.foldedUnread, [], 'neither config.py nor re-read server.py is marked folded-unread')

  // 2) Duplicate old `server.py` read, resolved <250-tok failed edit, and superseded <250-tok edit snippet are ALL swept!
  assert.ok(!prompt1.includes('stale_server_v1_1'), 'older read of server.py duplicated by kept full re-read is swept')
  assert.ok(prompt1.includes('fresh_server_v3_1'), 'latest full read of server.py remains verbatim')
  assert.ok(!prompt1.includes('failed_ctx_1'), 'resolved <250-tok failed-edit window on server.py is swept')
  assert.ok(!prompt1.includes('mid_server_v2_1'), 'superseded <250-tok post-edit window on server.py is swept')

  // 3) Unsuperseded <250-tok edit snippet on `other.py` stays exempt!
  assert.ok(prompt1.includes('keep_other_1'), 'unsuperseded <250-tok edit window on other.py stays exempt')

  // 4) Next step under budgetTokens remains 100% byte-for-byte append-only!
  const nextHistory: HistoryItem[] = [
    ...history,
    { kind: 'call', id: 'g_v3', name: 'grep', args: { pattern: 'v3', path: 'src' } },
    { kind: 'result', id: 'g_v3', name: 'grep', ok: true, text: 'src/server.py:1: v3' },
  ]
  const gen2 = new ScriptedGenerator(['>Done.</think>Verified.'])
  await decideStep({ history: nextHistory, tools, config, cwd: '/ws', generator: gen2 })
  const prompt2 = gen2.prompts[0]!
  const prefix1 = prompt1.slice(0, prompt1.length - 'Assistant: <think'.length)
  assert.ok(prompt2.startsWith(prefix1), 'subsequent step below budgetTokens is 100% byte-for-byte append-only')
})

test('auto-fold v2 pinUneditedRead and hardCap pre-archive in-place masking preserve causal tool calls', () => {
  // 1) pinUneditedRead: protects latest unedited read (<= 2400 tok) across Pass 2 when older bash outputs can be masked instead
  const pinCfg = resolveHistoryModeConfig({
    historyMode: 'auto-fold',
    worklistPinUneditedRead: true,
    worklistBudgetTokens: 4200,
    worklistEpochTargetTokens: 2500,
    worklistHardCapTokens: 8000,
  }).worklist!
  const pinHistory: HistoryItem[] = [
    { kind: 'user', text: 'Inspect logs and edit target.ts.' },
    { kind: 'call', id: 'b_old', name: 'bash', args: { command: 'pytest -v' } },
    { kind: 'result', id: 'b_old', name: 'bash', ok: true, text: makeLines('old_log', 55) },
    { kind: 'call', id: 'r_pin', name: 'read', args: { file_path: 'src/target.ts' } },
    { kind: 'result', id: 'r_pin', name: 'read', ok: true, text: makeLines('pinned_target', 35) }, // <= 2400 tok unedited read
    { kind: 'call', id: 'b_mid', name: 'bash', args: { command: 'pytest -k mid' } },
    { kind: 'result', id: 'b_mid', name: 'bash', ok: true, text: makeLines('mid_log', 55) },
    // Recent 3 pairs:
    { kind: 'call', id: 'b_r1', name: 'bash', args: { command: 'echo 1' } },
    { kind: 'result', id: 'b_r1', name: 'bash', ok: true, text: makeLines('rec1', 25) },
    { kind: 'call', id: 'b_r2', name: 'bash', args: { command: 'echo 2' } },
    { kind: 'result', id: 'b_r2', name: 'bash', ok: true, text: makeLines('rec2', 25) },
    { kind: 'call', id: 'b_r3', name: 'bash', args: { command: 'echo 3' } },
    { kind: 'result', id: 'b_r3', name: 'bash', ok: true, text: makeLines('rec3', 25) },
  ]
  const pinFold = foldWorklist(pinHistory, {
    systemTokens: 900,
    historyEmptyThink: true,
    cwd: '/app',
    ...pinCfg,
  })
  const pinResById = new Map(
    pinFold.items
      .filter((item): item is Extract<HistoryItem, { kind: 'result' }> => item.kind === 'result')
      .map(item => [item.id, item.text]),
  )
  assert.equal(pinResById.get('b_old')?.startsWith(FOLDED_OUTPUT_MARKER), true)
  assert.equal(pinResById.get('b_mid')?.startsWith(FOLDED_OUTPUT_MARKER), true)
  assert.equal(pinResById.get('r_pin')?.startsWith(FOLDED_OUTPUT_MARKER), false, 'pinned latest unedited read stays unmasked')
  assert.ok(!pinFold.foldedUnread.includes('/app/src/target.ts'))

  // 2) hardCap pre-archive masking: 3 huge read results inside keepRecentPairs=3 exceed hardCap ->
  //    masks older recent results in-place WITHOUT destructive Stage Archive (`duplicateFrom === 0`)!
  const hardCapHistory: HistoryItem[] = [
    { kind: 'user', text: 'Read 3 large modules.' },
    { kind: 'call', id: 'h1', name: 'read', args: { file_path: 'src/m1.ts' } },
    { kind: 'result', id: 'h1', name: 'read', ok: true, text: makeLines('mod1', 140) }, // ~2700 tok
    { kind: 'call', id: 'h2', name: 'read', args: { file_path: 'src/m2.ts' } },
    { kind: 'result', id: 'h2', name: 'read', ok: true, text: makeLines('mod2', 140) }, // ~2700 tok
    { kind: 'call', id: 'h3', name: 'read', args: { file_path: 'src/m3.ts' } },
    { kind: 'result', id: 'h3', name: 'read', ok: true, text: makeLines('mod3', 140) }, // ~2700 tok (latest pair -> kept verbatim!)
  ]
  const hardFold = foldWorklist(hardCapHistory, {
    systemTokens: 900,
    historyEmptyThink: true,
    cwd: '/app',
    passive: true,
    immediatePriorFold: true,
    inPlaceMask: true,
    budgetTokens: 7000,
    epochTargetTokens: 5000,
    hardCapTokens: 7500,
    keepRecentPairs: 3,
    exemptResultTokens: 250,
  })
  assert.ok(hardFold.promptTokens <= 7500, `expected <= 7500 hardCap via in-place masking, got ${hardFold.promptTokens}`)
  assert.equal(hardFold.duplicateFrom, 0, 'no destructive Stage Archive needed when in-place masking brings window <= hardCap')
  assert.ok(!hardFold.items.some(item => item.kind === 'note' && item.text.startsWith('[Stage archive')))
  assert.equal(hardFold.items.filter(item => item.kind === 'call').length, 3, 'all 3 causal tool calls remain in place')
  const latestRes = hardFold.items.find((item): item is Extract<HistoryItem, { kind: 'result' }> => item.kind === 'result' && item.id === 'h3')
  assert.ok(latestRes && !latestRes.text.startsWith(FOLDED_OUTPUT_MARKER), 'very latest pair stays verbatim')
})

test('auto-fold v2 P1 regressions: already-masked recent read does not trigger Pass 2 sweep, and suffix-only path match never collides without cwd', () => {
  // 1) At k=2, hardCap pre-archive masks the huge full read `r_big` of a.py inside keepRecentPairs=3.
  //    At k=3, Pass 2 must NOT treat the already-masked `r_big` as a live full read and sweep `r_short`!
  const shortReadA = '1: export const alpha = 1\n2: export const beta = 2\n'
  assert.ok(countTokens(shortReadA) < 250)
  const maskedRecentHistory: HistoryItem[] = [
    { kind: 'user', text: 'Inspect a.py and large logs.' },
    { kind: 'call', id: 'r_short', name: 'read', args: { file_path: 'src/a.py', offset: 1, limit: 2 } },
    { kind: 'result', id: 'r_short', name: 'read', ok: true, text: shortReadA },
    { kind: 'call', id: 'r_big', name: 'read', args: { file_path: 'src/a.py' } },
    { kind: 'result', id: 'r_big', name: 'read', ok: true, text: makeLines('big_a', 150) }, // ~2900 tok -> masked by hardCap at k=2!
    { kind: 'call', id: 'b_big1', name: 'bash', args: { command: 'pytest -v' } },
    { kind: 'result', id: 'b_big1', name: 'bash', ok: true, text: makeLines('log_big1', 150) }, // ~2900 tok
    { kind: 'call', id: 'b_big2', name: 'bash', args: { command: 'pytest -k last' } },
    { kind: 'result', id: 'b_big2', name: 'bash', ok: true, text: makeLines('log_big2', 150) }, // ~2900 tok -> crosses budget at k=3
  ]
  const maskedRecentFold = foldWorklist(maskedRecentHistory, {
    systemTokens: 900,
    historyEmptyThink: true,
    cwd: '/app',
    passive: true,
    immediatePriorFold: true,
    inPlaceMask: true,
    budgetTokens: 5200,
    epochTargetTokens: 4000,
    hardCapTokens: 5800,
    keepRecentPairs: 3,
    exemptResultTokens: 250,
  })
  const byId1 = new Map(
    maskedRecentFold.items
      .filter((item): item is Extract<HistoryItem, { kind: 'result' }> => item.kind === 'result')
      .map(item => [item.id, item.text]),
  )
  assert.equal(byId1.get('r_big')?.startsWith(FOLDED_OUTPUT_MARKER), true, 'r_big was masked by hardCap pre-archive')
  assert.equal(byId1.get('r_short')?.startsWith(FOLDED_OUTPUT_MARKER), false, 'sole remaining visible read of a.py stays unmasked')
  assert.ok(byId1.get('r_short')?.includes('export const alpha = 1'), 'r_short verbatim content survives Pass 2')

  // 2) Without cwd, `write("tests/a.py")` must NOT collide via suffix matching with `read("a.py")`!
  const noCwdHistory: HistoryItem[] = [
    { kind: 'user', text: 'Read a.py and write tests/a.py.' },
    { kind: 'call', id: 'b_big', name: 'bash', args: { command: 'pytest -v' } },
    { kind: 'result', id: 'b_big', name: 'bash', ok: true, text: makeLines('early_big', 110) },
    { kind: 'call', id: 'r_root_a', name: 'read', args: { file_path: 'a.py' } },
    { kind: 'result', id: 'r_root_a', name: 'read', ok: true, text: shortReadA },
    { kind: 'call', id: 'w_tests_a', name: 'write', args: { file_path: 'tests/a.py', content: 'assert True\n' } },
    { kind: 'result', id: 'w_tests_a', name: 'write', ok: true, text: 'created tests/a.py' },
    { kind: 'call', id: 'b_r1', name: 'bash', args: { command: 'echo 1' } },
    { kind: 'result', id: 'b_r1', name: 'bash', ok: true, text: makeLines('r1', 35) },
    { kind: 'call', id: 'b_r2', name: 'bash', args: { command: 'echo 2' } },
    { kind: 'result', id: 'b_r2', name: 'bash', ok: true, text: makeLines('r2', 35) },
    { kind: 'call', id: 'b_r3', name: 'bash', args: { command: 'echo 3' } },
    { kind: 'result', id: 'b_r3', name: 'bash', ok: true, text: makeLines('r3', 35) },
  ]
  const noCwdFold = foldWorklist(noCwdHistory, {
    systemTokens: 900,
    historyEmptyThink: true,
    passive: true,
    immediatePriorFold: true,
    inPlaceMask: true,
    budgetTokens: 4200,
    epochTargetTokens: 3200,
    hardCapTokens: 6000,
    keepRecentPairs: 3,
    exemptResultTokens: 250,
  })
  const byId2 = new Map(
    noCwdFold.items
      .filter((item): item is Extract<HistoryItem, { kind: 'result' }> => item.kind === 'result')
      .map(item => [item.id, item.text]),
  )
  assert.equal(byId2.get('r_root_a')?.startsWith(FOLDED_OUTPUT_MARKER), false, 'read("a.py") is NOT swept by write("tests/a.py")')
  assert.deepEqual(noCwdFold.foldedUnread, [], 'no false foldedUnread on a.py')
})

test('auto-fold v2 token accounting stays within 25 tokens across postToolReminderMode current_turn / failure_only / none', () => {
  const tools = buildCatalog(offeredTools, { mode: 'mapped', names: 'dsh' })
  const system = systemPrompt(tools, 'full', undefined, 'You are a coding agent powered by the rwkv model.')
  const v2Cfg = resolveHistoryModeConfig({ historyMode: 'auto-fold' }).worklist!

  const history: HistoryItem[] = [
    { kind: 'user', text: 'Check 12 files and commands.' },
    { kind: 'note', text: 'Current working directory: "/app".' },
  ]
  for (let i = 1; i <= 12; i++) {
    history.push({ kind: 'call', id: `c${i}`, name: i % 4 === 0 ? 'bash' : 'read', args: i % 4 === 0 ? { command: `cmd_${i}` } : { file_path: `src/f${i}.ts` } })
    history.push({
      kind: 'result',
      id: `c${i}`,
      name: i % 4 === 0 ? 'bash' : 'read',
      ok: i !== 5 && i !== 9,
      text: i % 3 === 0 ? `short_output_${i}` : makeLines(`f${i}`, 40),
    })
  }

  const measured: Record<string, { foldTok: number; trueTok: number; rendered: string }> = {}
  for (const mode of ['current_turn', 'failure_only', 'none'] as const) {
    const { entries, fold } = worklistEntries(history, {
      tools,
      postToolReminder: POST_TOOL_REMINDER_THINK,
      postToolReminderMode: mode,
      systemTokens: countTokens(system),
      historyEmptyThink: true,
      cwd: '/app',
      ...v2Cfg,
    })
    const rendered = renderPrompt([{ role: 'system', text: system }, ...entries], {
      thinking: 'full',
      historyEmptyThink: true,
    })
    const trueTok = countTokens(rendered)
    const diff = Math.abs(fold.promptTokens - trueTok)
    assert.ok(diff <= 25, `mode=${mode}: expected fold.promptTokens (${fold.promptTokens}) within 25 of rendered (${trueTok}), diff=${diff}`)
    measured[mode] = { foldTok: fold.promptTokens, trueTok, rendered }
  }

  // Default unset must match explicit current_turn byte-for-byte in auto-fold v2
  const { entries: unsetEntries, fold: unsetFold } = worklistEntries(history, {
    tools,
    postToolReminder: POST_TOOL_REMINDER_THINK,
    systemTokens: countTokens(system),
    historyEmptyThink: true,
    cwd: '/app',
    ...v2Cfg,
  })
  const unsetRendered = renderPrompt([{ role: 'system', text: system }, ...unsetEntries], {
    thinking: 'full',
    historyEmptyThink: true,
  })
  assert.equal(unsetRendered, measured.current_turn!.rendered, 'auto-fold v2 unset postToolReminderMode must match current_turn byte-for-byte')
  assert.equal(unsetFold.promptTokens, measured.current_turn!.foldTok)
  assert.ok(measured.none!.trueTok < measured.failure_only!.trueTok, 'none removes failure reminders vs failure_only')
  assert.ok(measured.failure_only!.trueTok < measured.current_turn!.trueTok, 'failure_only removes ok reminders vs current_turn')
})
