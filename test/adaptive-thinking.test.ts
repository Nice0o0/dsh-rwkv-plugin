import assert from 'node:assert/strict'
import test from 'node:test'
import { RwkvAdapter } from '../src/adapter.ts'
import type { GenerateRequest, GenerateResult, Generator } from '../src/backend/generator.ts'
import { decideStep, DEFAULT_HARNESS, type HarnessConfig } from '../src/core/agent.ts'
import { foldCompletedTurn, foldCompletedTurnCompact, historyItemPromptBytes, itemsTokens } from '../src/core/fold-pairs.ts'
import type { HistoryItem } from '../src/core/policy.ts'
import { formatHistoryThink, renderPrompt, systemPrompt } from '../src/core/prompt.ts'
import { ThinkSplitter } from '../src/core/step-gates.ts'
import type { WireTool } from '../src/core/tools.ts'
import { foldWorklist } from '../src/core/worklist.ts'
import { countTokens, truncateTokensHeadTail } from '../src/tokenizer.ts'

const TOOLS: WireTool[] = [
  {
    name: 'read',
    dshName: 'read',
    description: 'Read a UTF-8 text file.',
    arguments: '{"file_path":"path"}',
    toDsh: args => args,
    fromDsh: args => args,
  },
]

function scriptedGenerator(steps: Array<{ text: string; finish?: GenerateResult['finish']; stop?: string; chunks?: string[] }>): {
  generator: Generator
  requests: GenerateRequest[]
} {
  const requests: GenerateRequest[] = []
  let idx = 0
  const generator: Generator = {
    async generate(request, onDelta) {
      requests.push(request)
      const step = steps[idx++] ?? { text: 'Done.', finish: 'stop' as const }
      if (onDelta) {
        if (step.chunks) {
          for (const chunk of step.chunks) onDelta(chunk)
        } else {
          onDelta(step.text)
        }
      }
      return {
        text: step.text,
        finish: step.finish ?? 'stop',
        ...(step.stop ? { stop: step.stop } : {}),
      }
    },
  }
  return { generator, requests }
}

test('truncateTokensHeadTail respects exact RWKV token budget and UTF-8 boundaries', () => {
  const short = 'Inspect config.ts before editing.'
  assert.equal(truncateTokensHeadTail(short, 64), short)
  assert.equal(truncateTokensHeadTail(short, 0), short)

  const longEn = Array.from({ length: 60 }, (_, i) => `step_${i}: inspect configuration_module_${i} and verify assertions.`).join(' ')
  const capEn = 40
  const outEn = truncateTokensHeadTail(longEn, capEn)
  assert.ok(outEn.includes(' ... '), 'uses ASCII ellipsis separator')
  assert.ok(!outEn.includes('\uFFFD'), 'no replacement chars in English')
  assert.ok(countTokens(outEn) <= capEn, `expected <= ${capEn} tokens, got ${countTokens(outEn)}`)
  // Deterministic / append-only
  assert.equal(truncateTokensHeadTail(longEn, capEn), outEn)

  const longZh = '首先检查配置文件与路由逻辑，确认多轮上下文折叠时不会丢失关键状态。🚀✨ '.repeat(12)
  const capZh = 32
  const outZh = truncateTokensHeadTail(longZh, capZh)
  assert.ok(outZh.includes(' ... '))
  assert.ok(!outZh.includes('\uFFFD'), 'no broken multi-byte UTF-8 sequences in Chinese/emoji')
  assert.ok(countTokens(outZh) <= capZh, `expected <= ${capZh} tokens, got ${countTokens(outZh)}`)
})

test('thinking=auto prompt wording, bare Assistant ending, and token-capped history rendering', () => {
  const sysAuto = systemPrompt(TOOLS, 'auto')
  assert.ok(sysAuto.includes('If you think inside <think>...</think>'))
  assert.ok(!sysAuto.includes('Do not emit <think>'))

  const sysOff = systemPrompt(TOOLS, 'off')
  assert.ok(sysOff.includes('Do not emit <think>'))

  const longThink = Array.from({ length: 80 }, (_, i) => `reasoning_token_${i}`).join(' ')
  const prompt = renderPrompt(
    [
      { role: 'system', text: sysAuto },
      { role: 'user', text: 'Check app.ts' },
      { role: 'assistant', text: '<tool_call>{"name":"read","arguments":{"file_path":"app.ts"}}</tool_call>', reasoning: longThink },
    ],
    { thinking: 'auto', historyEmptyThink: false, historyThinkMaxTokens: 24 },
  )
  assert.ok(prompt.endsWith('Assistant:'), 'auto mode ends with bare Assistant:')
  assert.ok(prompt.includes(' ... '), 'overlong history thinking is truncated')
  const m = /<think>(.*?)<\/think>/.exec(prompt)
  assert.ok(m?.[1])
  assert.ok(countTokens(m[1]) <= 24)

  const prefilled = renderPrompt([{ role: 'user', text: 'Hi' }], { thinking: 'auto', prefill: 'Summary:\n' })
  assert.ok(prefilled.endsWith('Assistant: Summary:\n'))
})

test('ThinkSplitter adaptiveThink streams both spontaneous reasoning and prose live, and handles 0-think directly', () => {
  const r1: string[] = []
  const t1: string[] = []
  const s1 = new ThinkSplitter(d => r1.push(d), d => t1.push(d), false, false, true)
  for (const ch of '  <think>check file first</think>All tests pass.') s1.feed(ch)
  assert.equal(r1.join(''), 'check file first')
  assert.equal(t1.join(''), 'All tests pass.')

  const r2: string[] = []
  const t2: string[] = []
  const s2 = new ThinkSplitter(d => r2.push(d), d => t2.push(d), false, false, true)
  for (const ch of 'Direct answer without thinking.') s2.feed(ch)
  assert.equal(r2.join(''), '')
  assert.equal(t2.join(''), 'Direct answer without thinking.')

  const r3: string[] = []
  const t3: string[] = []
  const s3 = new ThinkSplitter(d => r3.push(d), d => t3.push(d), false, false, true)
  for (const ch of '<think>need to read</think><tool_call>{"name":"read","arguments":{"file_path":"a.py"}}</tool_call>') s3.feed(ch)
  assert.equal(r3.join(''), 'need to read')
  assert.equal(t3.join(''), '')
})

test('decideStep in thinking=auto rescues over-budget unclosed think and isolates intentional 0-think finals', async () => {
  const autoConfig: HarnessConfig = {
    ...DEFAULT_HARNESS,
    thinking: 'auto',
    historyEmptyThink: false,
    keepCompletedTurnReasoning: true,
    historyThinkMaxTokens: 32,
  }

  // 1) Over-budget unclosed <think> continuation rescue
  const rescue = scriptedGenerator([
    { text: '<think>deep analysis hitting token cap', finish: 'length' },
    { text: '<tool_call>{"name":"read","arguments":{"file_path":"a.ts"}}</tool_call>', finish: 'stop', stop: '</tool_call>' },
  ])
  const res1 = await decideStep({
    history: [{ kind: 'user', text: 'Inspect a.ts' }],
    tools: TOOLS,
    config: autoConfig,
    generator: rescue.generator,
  })
  assert.equal(res1.decision.type, 'tool')
  assert.equal(res1.generations, 2)
  assert.ok(rescue.requests[1]!.prompt.includes('\n</think>\n'))
  assert.ok(res1.reasoning?.includes('deep analysis'))

  // 2) Intentional 0-think final after a rejected attempt with reasoning must NOT inherit rejected reasoning
  const noLeak = scriptedGenerator([
    { text: '<think>try bad tool</think><tool_call>{"name":"unknown_tool","arguments":{}}</tool_call>', finish: 'stop' },
    { text: 'Final answer with zero thinking.', finish: 'stop' },
  ])
  const res2 = await decideStep({
    history: [{ kind: 'user', text: 'Explain status' }],
    tools: TOOLS,
    config: autoConfig,
    generator: noLeak.generator,
  })
  assert.equal(res2.decision.type, 'final')
  assert.equal(res2.reasoning, undefined, 'intentional 0-think final must not inherit rejected attempt reasoning')

  // 3) Salvage fallback still preserves lastAdaptiveReasoning so Turn 2+ does not lose reasoning
  const salvage = scriptedGenerator([
    { text: '<think>reasoning before parse failure</think><tool_call>broken', finish: 'stop' },
    { text: '<tool_call>broken2', finish: 'stop' },
    { text: '<tool_call>broken3', finish: 'stop' },
    { text: '<tool_call>broken4', finish: 'stop' },
  ])
  const res3 = await decideStep({
    history: [{ kind: 'user', text: 'Do task' }],
    tools: TOOLS,
    config: { ...autoConfig, protocolRetries: 1, fallbackSummary: false },
    generator: salvage.generator,
  })
  assert.equal(res3.decision.type, 'final')
  assert.equal(res3.decision.via, 'salvage')
  assert.equal(res3.reasoning, 'reasoning before parse failure')
})

test('keepCompletedTurnReasoning and historyThinkMaxTokens across foldCompletedTurnCompact and worklist Pass 1', () => {
  const longThink = Array.from({ length: 120 }, (_, i) => `thought_segment_${i}`).join(' ')
  const history: HistoryItem[] = [
    { kind: 'user', text: 'Turn 1 task' },
    { kind: 'call', id: 'c1', name: 'read', args: { file_path: 'src/a.ts' }, reasoning: longThink },
    { kind: 'result', id: 'c1', name: 'read', ok: true, text: 'export const x = 1\n' },
    { kind: 'assistant', text: 'Turn 1 complete.', reasoning: longThink },
    { kind: 'user', text: 'Turn 2 follow-up' },
  ]

  // Default behavior clears completed-turn reasoning (100% backward compatible)
  const foldedDefault = foldCompletedTurnCompact(history, 0, 4)
  const asstDefault = foldedDefault.find(i => i.kind === 'assistant')
  assert.equal(asstDefault?.kind === 'assistant' ? asstDefault.reasoning : 'missing', undefined)

  // Opt-in keepReasoning preserves final assistant reasoning in both compact and legacy folders
  const foldedKeep = foldCompletedTurnCompact(history, 0, 4, undefined, { keepReasoning: true })
  const asstKeep = foldedKeep.find(i => i.kind === 'assistant')
  assert.equal(asstKeep?.kind === 'assistant' ? asstKeep.reasoning : undefined, longThink)

  const foldedLegacyKeep = foldCompletedTurn(history, 0, 4, { keepReasoning: true })
  const legacyAsst = foldedLegacyKeep.find(i => i.kind === 'assistant')
  assert.equal(legacyAsst?.kind === 'assistant' ? legacyAsst.reasoning : undefined, longThink)

  // Token accounting reflects historyThinkMaxTokens
  const tokUncapped = itemsTokens(foldedKeep, false)
  const tokCapped = itemsTokens(foldedKeep, false, 32)
  assert.ok(tokCapped < tokUncapped)
  assert.ok(historyItemPromptBytes(asstKeep!, false, 32).includes(' ... '))

  // Worklist Pass 1 trims overlong prior-turn reasoning via 60/40 token cap instead of dropping Turn 1 assistant
  const wf = foldWorklist(history, {
    systemTokens: 100,
    budgetTokens: 2000,
    backboneMaxTokens: 90,
    passive: true,
    immediatePriorFold: true,
    inPlaceMask: true,
    historyEmptyThink: false,
    keepCompletedTurnReasoning: true,
    historyThinkMaxTokens: 100,
  })
  const priorAsst = wf.items.find(i => i.kind === 'assistant')
  assert.ok(priorAsst && priorAsst.kind === 'assistant' && priorAsst.reasoning)
  assert.ok(priorAsst.reasoning.includes(' ... '), 'Pass 1 uses 60/40 token truncation')
  assert.ok(countTokens(formatHistoryThink(priorAsst.reasoning, 100)) <= 64)
})

test('RwkvAdapter.stream in thinking=auto streams both reasoning and text blocks live', async () => {
  const adapter = new RwkvAdapter(() => ({
    models: [{ id: 'm', backend: 'lightning', baseURL: 'http://127.0.0.1:1', model: 'g1n' }],
    harness: { ...DEFAULT_HARNESS, thinking: 'auto', historyEmptyThink: false },
    toolMode: 'mapped',
    toolNames: 'dsh',
    excludeTools: [],
    includeDeveloper: false,
    loopGuard: true,
  }))
  const { generator } = scriptedGenerator([
    {
      text: '<think>plan reply</think>Hello world',
      chunks: ['<thi', 'nk>plan ', 'reply</thi', 'nk>Hello ', 'world'],
    },
  ])
  adapter.client = () => generator

  const chunks = []
  for await (const c of adapter.stream({
    provider: 'rwkv',
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
  })) {
    chunks.push(c)
  }
  const reasoningDeltas = chunks.filter(c => c.type === 'reasoning-delta').map(c => c.text).join('')
  const textDeltas = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
  const reasoningEnds = chunks.filter(c => c.type === 'block-end' && c.block.type === 'reasoning')
  const textEnds = chunks.filter(c => c.type === 'block-end' && c.block.type === 'text')

  assert.equal(reasoningDeltas, 'plan reply')
  assert.equal(textDeltas, 'Hello world')
  assert.equal(reasoningEnds.length, 1, 'no duplicate reasoning block')
  assert.equal(textEnds.length, 1)
})

test('R3 P0-1 & P1-1: truncateTokensHeadTail never panics on multi-byte UTF-8, enforces strict budget, idempotence, and literal U+FFFD', () => {
  const adversarial = [
    '首先检查配置文件与路由逻辑，确认多轮上下文折叠时不会丢失关键状态。🚀✨🎉🔥💯'.repeat(4),
    'Step 1: check ✓ and ✗ status markers in output logs and verify — em-dash handling.'.repeat(4),
    '检查一下這个繁體字和生僻字：龘靐齉齾爩鱻麤龗灪龖厵纞虋讟鬱鹽麷'.repeat(3),
    'a'.repeat(200),
    '\uFFFD'.repeat(100),
  ]
  for (const input of adversarial) {
    for (const cap of [1, 2, 3, 4, 5, 8, 16, 24, 32, 64, 128]) {
      const out = truncateTokensHeadTail(input, cap)
      const tok = countTokens(out)
      assert.ok(tok <= cap, `cap=${cap}: got ${tok} tokens for "${out.slice(0, 40)}"`)
      assert.equal(truncateTokensHeadTail(out, cap), out, `cap=${cap}: must be strictly idempotent`)
    }
  }
  const fffd = truncateTokensHeadTail('\uFFFD'.repeat(100), 10)
  assert.ok(fffd.length > 0, 'literal U+FFFD input must not be wiped to empty string')
  assert.ok(countTokens(fffd) <= 10)
})

test('R3 P0-2: RwkvAdapter.stream multi-attempt settlement prevents rejected reasoning leak and preamble text corruption', async () => {
  const makeAdapter = (steps: Array<{ text: string; finish?: GenerateResult['finish']; stop?: string; chunks?: string[] }>) => {
    const adapter = new RwkvAdapter(() => ({
      models: [{ id: 'm', backend: 'lightning', baseURL: 'http://127.0.0.1:1', model: 'g1n' }],
      harness: { ...DEFAULT_HARNESS, thinking: 'auto', historyEmptyThink: false },
      toolMode: 'mapped',
      toolNames: 'dsh',
      excludeTools: [],
      includeDeveloper: false,
      loopGuard: true,
    }))
    adapter.client = () => scriptedGenerator(steps).generator
    return adapter
  }

  // Scenario A: Attempt 0 rejected tool with reasoning -> Attempt 1 intentional 0-think final
  const a1 = makeAdapter([
    { text: '<think>wrong plan</think><tool_call>{"name":"bad","arguments":{}}</tool_call>' },
    { text: 'Direct final answer' },
  ])
  const c1 = []
  for await (const c of a1.stream({
    provider: 'rwkv',
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Check' }] }],
  })) c1.push(c)
  const rEnd1 = c1.flatMap(c => c.type === 'block-end' && c.block.type === 'reasoning' ? [c.block.text] : [])
  const tEnd1 = c1.flatMap(c => c.type === 'block-end' && c.block.type === 'text' ? [c.block.text] : [])
  assert.equal(rEnd1.length, 1)
  assert.equal(rEnd1[0], '', 'rejected reasoning cleared on 0-think final')
  assert.equal(tEnd1[0], 'Direct final answer')

  // Scenario B: Attempt 0 preamble + rejected tool -> Attempt 1 <think> + final answer
  const a2 = makeAdapter([
    { text: 'Let me check.\n<tool_call>{"name":"bad","arguments":{}}</tool_call>' },
    { text: '<think>second thought</think>Actual final answer' },
  ])
  const c2 = []
  for await (const c of a2.stream({
    provider: 'rwkv',
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Check' }] }],
  })) c2.push(c)
  const rEnd2 = c2.flatMap(c => c.type === 'block-end' && c.block.type === 'reasoning' ? [c.block.text] : [])
  const tEnd2 = c2.flatMap(c => c.type === 'block-end' && c.block.type === 'text' ? [c.block.text] : [])
  assert.equal(tEnd2.length, 1)
  assert.equal(tEnd2[0], 'Actual final answer', 'must not concatenate stale preamble')
  assert.equal(rEnd2.length, 1)
  assert.equal(rEnd2[0], 'second thought', 'attempt 2 reasoning preserved')
})

test('R3 P1-2: thinking=auto does not inject </think> into ordinary prose that mentions <think> mid-sentence', async () => {
  const { generator, requests } = scriptedGenerator([
    { text: 'Here is how <think> tags work in RWKV models when truncated', finish: 'length' },
    { text: 'Concise final answer.', finish: 'stop' },
  ])
  const res = await decideStep({
    history: [{ kind: 'user', text: 'Explain tags' }],
    tools: TOOLS,
    config: { ...DEFAULT_HARNESS, thinking: 'auto', historyEmptyThink: false },
    generator,
  })
  assert.equal(res.decision.type, 'final')
  assert.equal(res.decision.text, 'Concise final answer.')
  assert.ok(
    requests.every(r => !r.prompt.includes('\n</think>\n')),
    'must not inject synthetic </think> continuation into mid-prose <think> mention',
  )
})

test('forced answer-stage empty-think closeout preserves lastStepReasoning while ordinary finals stay isolated', async () => {
  const autoConfig: HarnessConfig = {
    ...DEFAULT_HARNESS,
    thinking: 'auto',
    historyEmptyThink: false,
    keepCompletedTurnReasoning: true,
    historyThinkMaxTokens: 160,
  }
  const priorHistory: HistoryItem[] = [
    { kind: 'user', text: 'Read a.ts and summarize' },
    { kind: 'call', id: 'c1', name: 'read', args: { file_path: 'a.ts' }, reasoning: 'inspect a.ts' },
    { kind: 'result', id: 'c1', name: 'read', ok: true, text: 'export const x = 42\n' },
  ]

  // 1) Duplicate-call closeout in decideStep with reasoning -> forced answer-stage emits empty <think></think> + final -> preserves lastStepReasoning
  const dupRead = '<think>summarizing x=42 from a.ts</think><tool_call>{"name":"read","arguments":{"file_path":"a.ts"}}</tool_call>'
  const fromDecide = scriptedGenerator([
    { text: dupRead, finish: 'stop' },
    { text: dupRead, finish: 'stop' },
    { text: '<think></think>x is 42.', finish: 'stop' },
  ])
  const res1 = await decideStep({
    history: priorHistory,
    tools: TOOLS,
    config: autoConfig,
    generator: fromDecide.generator,
  })
  assert.equal(res1.decision.type, 'final')
  assert.equal(res1.decision.via, 'answer-stage')
  assert.equal(res1.reasoning, 'summarizing x=42 from a.ts')

  // 2) answer-stage attempt 0 thinks + emits invalid tool -> attempt 1 answers with empty <think> -> prefers fresher priorThink
  const dupReadInit = '<think>initial decide thought</think><tool_call>{"name":"read","arguments":{"file_path":"a.ts"}}</tool_call>'
  const fromPrior = scriptedGenerator([
    { text: dupReadInit, finish: 'stop' },
    { text: dupReadInit, finish: 'stop' },
    { text: '<think>refined answer-stage thought</think><tool_call>{"name":"read","arguments":{"file_path":"a.ts"}}</tool_call>', finish: 'stop' },
    { text: 'Final answer is 42.', finish: 'stop' },
  ])
  const res2 = await decideStep({
    history: priorHistory,
    tools: TOOLS,
    config: autoConfig,
    generator: fromPrior.generator,
  })
  assert.equal(res2.decision.type, 'final')
  assert.equal(res2.decision.via, 'answer-stage')
  assert.equal(res2.reasoning, 'refined answer-stage thought')

  // 3) thinking='empty' never attaches reasoning on answer-stage closeout
  const emptyDup = '><tool_call>{"name":"read","arguments":{"file_path":"a.ts"}}</tool_call>'
  const emptyMode = scriptedGenerator([
    { text: emptyDup, finish: 'stop' },
    { text: emptyDup, finish: 'stop' },
    { text: '>x is 42.', finish: 'stop' },
  ])
  const res3 = await decideStep({
    history: priorHistory,
    tools: TOOLS,
    config: { ...autoConfig, thinking: 'empty' },
    generator: emptyMode.generator,
  })
  assert.equal(res3.decision.type, 'final')
  assert.equal(res3.decision.via, 'answer-stage')
  assert.equal(res3.reasoning, undefined)
})

