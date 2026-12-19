import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { RwkvAdapter } from '../src/adapter.ts'
import type { GenerateRequest, GenerateResult } from '../src/backend/generator.ts'
import { DEFAULT_HARNESS } from '../src/core/agent.ts'
import { isFoldedUnreadPath, setFoldedUnreadPaths } from '../src/folded-read-guard.ts'
import { memoryTraces } from '../src/traces.ts'

async function run(purpose: string, result: GenerateResult, extra: Record<string, unknown> = {}) {
  const requests: GenerateRequest[] = []
  const adapter: RwkvAdapter = new RwkvAdapter(() => ({
    models: [{ id: 'test', model: 'test', backend: 'lightning', baseURL: 'http://localhost' }],
    harness: { ...DEFAULT_HARNESS, thinking: 'auto', taskContract: 'AGENT ONLY' },
    toolNames: 'dsh', toolMode: 'mapped', excludeTools: [], includeDeveloper: false, loopGuard: true,
    onFoldEvent() { assert.fail('unexpected fold') },
  }))
  adapter.client = () => ({ async generate(request) { requests.push(request); return result } })
  const sessionId = 'side-' + purpose
  setFoldedUnreadPaths(sessionId, ['/a.py'])
  const options = {
    purpose, sessionId, provider: 'rwkv', model: 'test', temperature: 0, maxTokens: 32,
    system: 'Host policy', messages: [{ role: 'user', content: [{ type: 'text', text: 'Task' }] }],
    ...extra,
  } as unknown as Parameters<RwkvAdapter['stream']>[0]
  const assembler = new BlockAssembler()
  for await (const chunk of adapter.stream(options)) assembler.push(chunk)
  assert.equal(isFoldedUnreadPath(sessionId, ['/a.py']), true)
  return { requests, blocks: assembler.blocks(), finish: assembler.finish, sessionId }
}

for (const purpose of ['session-title', 'auto-review', 'timeline-report', 'compaction', 'future-purpose']) {
  test(purpose + ' uses one text generation and preserves the main session', async () => {
    const text = '{"risk":"high","decision":"deny"}'
    const { requests, blocks, finish, sessionId } = await run(purpose, { text: '<think>check</think>' + text, finish: 'stop' })
    assert.equal(requests.length, 1)
    const request = requests[0]!
    assert.equal(request.sampling.temperature, 0)
    assert.equal(request.sessionId, sessionId)
    assert.equal(request.maxTokens, 32)
    assert.match(request.prompt, /System: Host policy/)
    assert.doesNotMatch(request.prompt, /Choose one action|AGENT ONLY|<tools>|coding agent/)
    assert.deepEqual(blocks, [{ type: 'text', text }])
    assert.equal(finish.kind, 'stop')
    if (purpose === 'auto-review') assert.equal(memoryTraces.get(sessionId), undefined)
  })
}

test('compaction retains evidence and never emits an executable tool call', async () => {
  const text = '<tool_call>{"name":"read","arguments":{"file_path":"a"}}</tool_call>'
  const { requests, blocks } = await run('compaction', { text, finish: 'stop' }, {
    tools: [{ name: 'read', description: 'Read', parameters: { type: 'object' } }],
    messages: [
      { role: 'developer', content: [{ type: 'text', text: 'Developer instructions' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Previous answer' }, { type: 'tool-call', id: '1', name: 'read', arguments: '{"file_path":"a"}' }] },
      { role: 'tool', toolCallId: '1', isError: true, content: [{ type: 'text', text: 'Missing file' }] },
      { role: 'user', content: [{ type: 'text', text: 'Summarize' }] },
    ],
  })
  assert.match(requests[0]!.prompt, /Developer instructions.*Previous answer.*read.*file_path.*Missing file.*Summarize/s)
  assert.doesNotMatch(requests[0]!.prompt, /<tools>/)
  assert.deepEqual(blocks, [{ type: 'text', text }])
})

for (const text of ['<think>unfinished', 'a partial answer']) {
  test('hard budget with ' + text, async () => {
    const { requests, finish, blocks } = await run('session-title', { text, finish: 'length', completionTokens: 7 }, { maxTokens: 7 })
    assert.deepEqual(requests.map(r => r.maxTokens), [7])
    assert.equal(finish.kind, 'max-tokens')
    assert.ok(!JSON.stringify(blocks).includes('unfinished'))
  })
}

test('cancelled auxiliary call never retries', async () => {
  const { requests, finish } = await run('timeline-report', { text: '', finish: 'cancelled' })
  assert.equal(finish.kind, 'aborted')
  assert.equal(requests.length, 1)
})

test('invalid auxiliary budgets and indeterminate review outcomes fail explicitly', async () => {
  await assert.rejects(run('session-title', { text: '', finish: 'stop' }, { maxTokens: 0 }), /maxTokens/)
  await assert.rejects(run('auto-review', { text: '{"risk":"low","decision":"allow"}', finish: 'unknown' }), /finish reason/)
  const { requests, finish } = await run('compaction', { text: '', finish: 'stop' }, { signal: AbortSignal.abort() })
  assert.equal(requests.length, 0)
  assert.equal(finish.kind, 'aborted')
})

test('auxiliary cap and finish survive both HTTP transports', async t => {
  const sent: { url: string; prompt: string; maxTokens: number; temperature: number }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const data = JSON.parse(body)
    sent.push({ url: req.url!, prompt: data.prompt ?? data.contents[0], maxTokens: data.max_tokens, temperature: data.temperature })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const choice = data.contents ? { delta: { content: '<think>partial' } } : { text: '<think>partial' }
    res.end('data: ' + JSON.stringify({ choices: [{ ...choice, finish_reason: 'length' }] }) + '\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  for (const backend of ['lightning', 'irwkv'] as const) {
    const adapter: RwkvAdapter = new RwkvAdapter(() => ({
      models: [{ id: 'test', model: 'test', backend, baseURL: 'http://127.0.0.1:' + addr.port }],
      harness: DEFAULT_HARNESS, toolNames: 'dsh', toolMode: 'mapped',
      excludeTools: [], includeDeveloper: false, loopGuard: true,
    }))
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: 'rwkv', model: 'test', purpose: 'timeline-report', temperature: 0, maxTokens: 7,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Report' }] }],
    })) chunks.push(chunk)
    assert.deepEqual(chunks.map(c => c.type), ['usage', 'finish'])
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'max-tokens' } })
  }
  assert.equal(sent.length, 2)
  assert.ok(sent[0]!.url.endsWith('/batch/completions'))
  assert.ok(sent[1]!.url.endsWith('/completions'))
  for (const entry of sent) {
    assert.equal(entry.maxTokens, 7)
    assert.equal(entry.temperature, 0)
    assert.equal(entry.prompt, 'User: Report\n\nAssistant:')
  }
})

test('sessionless reports retain their controls and respect the configured ceiling', async () => {
  const { requests, blocks } = await run('timeline-report', { text: '{"summary":"done"}', finish: 'stop' }, {
    sessionId: undefined, stop: ['END_REPORT'], maxTokens: DEFAULT_HARNESS.answerMaxTokens + 100,
  })
  assert.equal(requests[0]?.sessionId, undefined)
  assert.ok(requests[0]?.stops.includes('END_REPORT'))
  assert.equal(requests[0]?.maxTokens, DEFAULT_HARNESS.answerMaxTokens)
  assert.deepEqual(blocks, [{ type: 'text', text: '{"summary":"done"}' }])
})

test('an auxiliary request without an explicit cap uses the answer budget and a tagged trace', async () => {
  const { requests, sessionId } = await run('compaction', { text: 'Summary', finish: 'stop' }, { maxTokens: undefined })
  assert.equal(requests[0]?.maxTokens, DEFAULT_HARNESS.answerMaxTokens)
  const trace = memoryTraces.get(sessionId)?.at(-1)
  assert.equal(trace?.purpose, 'compaction')
  assert.equal(trace?.output, 'Summary')
})
