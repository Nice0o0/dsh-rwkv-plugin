// Sampling override plumbing (eval/collection `--plugin-config {"sampling": ...}`)
// and the opt-in per-token logprob recording path.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import Schema from '@deepseek-ai/schemastery'
import { LightningClient } from '../src/backend/lightning.ts'
import { finishCompletion, readCompletionStream } from '../src/backend/stream.ts'
import { IRWKVClient } from '../src/backend/irwkv.ts'
import { readCompletionPayload, type GenerateRequest, type GenerateResult, type Generator, type TokenLogprob } from '../src/backend/generator.ts'
import { decideStep, DEFAULT_HARNESS, type GenerationTrace, type HarnessConfig } from '../src/core/agent.ts'
import { AGENT_FAST_SAMPLING, resolveSampling } from '../src/core/defaults.ts'
import type { HistoryItem } from '../src/core/policy.ts'
import { buildCatalog } from '../src/core/tools.ts'
import { Config } from '../src/index.ts'
import { appendSessionTrace, MemoryTraces, readTrace, TraceLocation } from '../src/traces.ts'

const tools = buildCatalog([{ name: 'read', description: '', parameters: {} }], { mode: 'mapped' })
const history: HistoryItem[] = [{ kind: 'user', text: 'What is in a.txt?' }]

function asyncListen(server: Server): Promise<string> {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const address = server.address() as { port: number }
    resolve(`http://127.0.0.1:${address.port}`)
  }))
}

function sendJson(response: import('node:http').ServerResponse, value: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

// ---------------------------------------------------------------------------
// resolveSampling: partial overrides + clear errors
// ---------------------------------------------------------------------------

test('resolveSampling: no override returns the untouched agent-fast preset', () => {
  assert.deepEqual(resolveSampling(), AGENT_FAST_SAMPLING)
  assert.deepEqual(resolveSampling(null), AGENT_FAST_SAMPLING)
  assert.deepEqual(resolveSampling({}), AGENT_FAST_SAMPLING)
  assert.equal(resolveSampling({}).temperature, 0.35)
})

test('resolveSampling: rollout temperature 1.0 overrides only the given fields', () => {
  const sampling = resolveSampling({ temperature: 1.0, topP: 0.95, presencePenalty: 0, frequencyPenalty: 0 })
  assert.deepEqual(sampling, {
    temperature: 1.0,
    topK: 65536,
    topP: 0.95,
    presencePenalty: 0,
    frequencyPenalty: 0,
    penaltyDecay: 0.996,
  })
})

test('resolveSampling: invalid values fail with a readable field-level error', () => {
  assert.throws(() => resolveSampling({ temperature: 0 }), /sampling\.temperature must be > 0 \(got 0\)/)
  assert.throws(() => resolveSampling({ temperature: -0.5 }), /sampling\.temperature must be > 0/)
  assert.throws(() => resolveSampling({ temperature: Number.NaN }), /sampling\.temperature must be a finite number/)
  assert.throws(() => resolveSampling({ topP: 0 }), /sampling\.topP must be > 0/)
  assert.throws(() => resolveSampling({ topP: 1.01 }), /sampling\.topP must be <= 1/)
  assert.throws(() => resolveSampling({ topK: -1 }), /sampling\.topK must be a non-negative integer/)
  assert.throws(() => resolveSampling({ topK: 1.5 }), /sampling\.topK must be a non-negative integer/)
  assert.throws(() => resolveSampling({ penaltyDecay: 0 }), /sampling\.penaltyDecay must be > 0/)
  assert.throws(() => resolveSampling({ penaltyDecay: 1.5 }), /sampling\.penaltyDecay must be <= 1/)
  assert.throws(() => resolveSampling({ temperatue: 1 } as never), /unknown field\(s\) temperatue/)
  assert.throws(() => resolveSampling([] as never), /sampling must be a JSON object \(got array\)/)
})

test('plugin config schema: partial sampling merges, defaults stay the agent-fast preset', () => {
  const rollout = Config({ sampling: { temperature: 1.0 } })
  assert.deepEqual(rollout.sampling.get(), { ...AGENT_FAST_SAMPLING, temperature: 1.0 })
  const defaults = Config({})
  assert.deepEqual(defaults.sampling.get(), AGENT_FAST_SAMPLING)
  assert.equal(defaults.recordTokenLogprobs.get(), false)
  assert.equal(Config({ recordTokenLogprobs: true }).recordTokenLogprobs.get(), true)
})

test('sampling survives both DSH volatile form and client settings serialization', () => {
  const field = Config.dict!.sampling!
  const form = new Schema(field.toJSON())
  delete form.meta.volatile
  const wire = JSON.parse(JSON.stringify(Schema.object({ sampling: form }).toJSON()))
  const client = new Schema(wire)
  const sampling = Config({ sampling: { topP: 0.7 } }).sampling.get()
  assert.deepEqual(client({ sampling }), { sampling })
  assert.equal(JSON.stringify(wire).includes('"callback"'), false)
})

test('plugin config schema rejects invalid sampling at load time with a field-level error', () => {
  assert.throws(() => Config({ sampling: { temperature: 0 } }), /invalid sampling config: sampling\.temperature must be > 0 \(got 0\)/)
  assert.throws(() => Config({ sampling: { topP: 1.5 } }), /sampling\.topP must be <= 1/)
  assert.throws(() => Config({ sampling: { temperatue: 1 } as never }), /unknown field\(s\) temperatue/)
})

// ---------------------------------------------------------------------------
// decideStep wiring: sampling reaches the generator request; logprobs reach the trace
// ---------------------------------------------------------------------------

test('decideStep sends the configured sampling and records token logprobs when enabled', async () => {
  const requests: GenerateRequest[] = []
  const traces: GenerationTrace[] = []
  const tokenLogprobs: TokenLogprob[] = [
    { token: '<think>', logprob: -0.12, tokenId: 100 },
    { token: 'ok', logprob: -0.05, tokenId: 101 },
    { token: '好的。</think>完成。', logprob: -0.3, tokenId: 102 },
  ]
  const generator: Generator = {
    generate(request: GenerateRequest): Promise<GenerateResult> {
      requests.push(request)
      return Promise.resolve({ text: '<think>ok</think>好的。</think>完成。', finish: 'stop', tokenLogprobs, completionTokens: 3 })
    },
  }
  const config: HarnessConfig = {
    ...DEFAULT_HARNESS,
    sampling: resolveSampling({ temperature: 1.0, topP: 0.95 }),
    recordTokenLogprobs: true,
  }
  await decideStep({ history, tools, config, generator, hooks: { trace: trace => traces.push(trace) } })

  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0]!.sampling, { ...AGENT_FAST_SAMPLING, temperature: 1.0, topP: 0.95 })
  assert.equal(requests[0]!.logprobs, true)
  const finalTrace = traces.find(trace => trace.outcome === 'final' && trace.stage === 'decision')
  assert.ok(finalTrace !== undefined)
  assert.deepEqual(finalTrace.tokenLogprobs, tokenLogprobs)
})

test('decideStep accumulates logprobs across the think-stop resume generations', async () => {
  const requests: GenerateRequest[] = []
  const traces: GenerationTrace[] = []
  const outputs = [
    { text: '<think>plan', finish: 'stop' as const, stop: '</tool_call>', tokenLogprobs: [{ token: '<think>', logprob: -0.1 }] },
    { text: '</think>\n<tool_call>{"name":"read","arguments":{"file_path":"a.txt"}}</tool_call>', finish: 'stop' as const, tokenLogprobs: [{ token: 'read', logprob: -0.2 }, { token: '.', logprob: -0.3 }] },
  ]
  const generator: Generator = {
    generate(request: GenerateRequest): Promise<GenerateResult> {
      requests.push(request)
      const next = outputs.shift()
      if (next === undefined) throw new Error('unexpected extra generation')
      return Promise.resolve(next)
    },
  }
  const tracesOut: GenerationTrace[] = []
  const config: HarnessConfig = { ...DEFAULT_HARNESS, recordTokenLogprobs: true, guards: false }
  await decideStep({ history, tools, config, generator, hooks: { trace: trace => tracesOut.push(trace) } })
  // The resume appends a textual `</tool_call>` fixup; only sampled tokens are recorded.
  assert.deepEqual(tracesOut.at(-1)!.tokenLogprobs, [
    { token: '<think>', logprob: -0.1 },
    { token: 'read', logprob: -0.2 },
    { token: '.', logprob: -0.3 },
  ])
})

test('decideStep with recording off never requests logprobs and keeps trace bytes unchanged', async () => {
  const requests: GenerateRequest[] = []
  const traces: GenerationTrace[] = []
  const generator: Generator = {
    generate(request: GenerateRequest): Promise<GenerateResult> {
      requests.push(request)
      return Promise.resolve({ text: '<think>ok</think>好的。</think>完成。', finish: 'stop', completionTokens: 3 })
    },
  }
  await decideStep({ history, tools, config: DEFAULT_HARNESS, generator, hooks: { trace: trace => traces.push(trace) } })
  assert.equal(requests[0]!.logprobs, undefined)
  assert.equal('tokenLogprobs' in (traces.at(-1)!), false)
  assert.deepEqual(requests[0]!.sampling, AGENT_FAST_SAMPLING)
})

// ---------------------------------------------------------------------------
// Non-streaming logprob path: request shape, response parsing, stop alignment
// ---------------------------------------------------------------------------

test('LightningClient logprob mode posts stream:false + logprobs:true and returns token logprobs', async () => {
  const seen: Record<string, unknown>[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    seen.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
    sendJson(response, {
      choices: [{
        index: 0,
        message: { content: 'abcSTOPdef' },
        finish_reason: 'stop',
        logprobs: { content: [{ token: 'abc', logprob: -0.1, token_id: 7 }, { token: 'STOP', logprob: -0.2, token_id: 8 }, { token: 'def', logprob: -0.3, token_id: 9 }] },
      }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    })
  })
  const baseURL = await asyncListen(server)
  try {
    const client = new LightningClient({ baseURL, model: 'm', loopGuard: true })
    const result = await client.generate({
      prompt: 'p', maxTokens: 64, stops: ['STOP'], sampling: AGENT_FAST_SAMPLING, logprobs: true,
    })
    assert.equal(seen[0]!.stream, false)
    assert.equal(seen[0]!.logprobs, true)
    assert.equal(seen[0]!.temperature, 0.35)
    assert.equal(result.text, 'abc')
    assert.equal(result.stop, 'STOP')
    assert.equal(result.finish, 'stop')
    assert.equal(result.promptTokens, 12)
    assert.deepEqual(result.tokenLogprobs, [{ token: 'abc', logprob: -0.1, tokenId: 7 }])
  } finally {
    server.close()
  }
})

test('streaming request body is byte-identical (no logprobs field) when recording is off', async () => {
  let body: Record<string, unknown> = {}
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n')
    response.end('data: [DONE]\n\n')
  })
  const baseURL = await asyncListen(server)
  try {
    const client = new LightningClient({ baseURL, model: 'm', loopGuard: true })
    const result = await client.generate({ prompt: 'p', maxTokens: 64, stops: ['STOP'], sampling: AGENT_FAST_SAMPLING })
    assert.equal(body.stream, true)
    assert.equal(body.chunk_size, 1)
    assert.equal('logprobs' in body, false)
    assert.equal(result.text, 'ok')
  } finally {
    server.close()
  }
})

test('IRWKVClient logprob mode returns legacy completion logprobs', async () => {
  let body: Record<string, unknown> = {}
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    sendJson(response, {
      choices: [{
        index: 0,
        text: 'hello world',
        finish_reason: 'stop',
        logprobs: { tokens: ['hello', ' world'], token_logprobs: [-0.05, -0.1], token_ids: [1, 2] },
      }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    })
  })
  const baseURL = await asyncListen(server)
  try {
    const client = new IRWKVClient({ baseURL, model: 'm', loopGuard: true })
    const result = await client.generate({ prompt: 'p', maxTokens: 64, stops: [], sampling: AGENT_FAST_SAMPLING, logprobs: true })
    assert.equal(body.stream, false)
    assert.equal(body.logprobs, true)
    assert.equal(result.text, 'hello world')
    assert.deepEqual(result.tokenLogprobs, [{ token: 'hello', logprob: -0.05, tokenId: 1 }, { token: ' world', logprob: -0.1, tokenId: 2 }])
  } finally {
    server.close()
  }
})

test('readCompletionPayload accepts chat and legacy shapes and rejects error bodies', () => {
  assert.deepEqual(readCompletionPayload({
    choices: [{ message: { content: 'x' }, finish_reason: 'length', logprobs: { content: [{ token: 'x', logprob: -1 }] } }],
  }), { text: 'x', finish: 'length', tokenLogprobs: [{ token: 'x', logprob: -1 }] })
  assert.deepEqual(readCompletionPayload({
    choices: [{ text: 'y', stop_reason: 'end', logprobs: { tokens: ['y'], token_logprobs: [-2], token_ids: [3] } }],
  }), { text: 'y', stop: 'end', tokenLogprobs: [{ token: 'y', logprob: -2, tokenId: 3 }] })
  assert.throws(() => readCompletionPayload({ object: 'error', message: 'boom' }), /completion error: boom/)
})

test('finishCompletion: stop cut drops the tail logprobs; length cap is preserved', () => {
  const result = finishCompletion({
    text: 'aaaSTOPbbb',
    finish: 'stop',
    tokenLogprobs: [{ token: 'aaa', logprob: -0.1 }, { token: 'STOP', logprob: -0.2 }, { token: 'bbb', logprob: -0.3 }],
  }, { stops: ['STOP'], maxTokens: 64, loopGuard: false })
  assert.equal(result.text, 'aaa')
  assert.equal(result.stop, 'STOP')
  assert.deepEqual(result.tokenLogprobs, [{ token: 'aaa', logprob: -0.1 }])
  const capped = finishCompletion({ text: 'x', finish: 'stop', completionTokens: 64 }, { stops: [], maxTokens: 64, loopGuard: false })
  assert.equal(capped.finish, 'length')
})

// ---------------------------------------------------------------------------
// Trace persistence: the field reaches the JSONL record the collectors read
// ---------------------------------------------------------------------------

test('trace JSONL persists tokenLogprobs only when present', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rwkv-logprob-trace-'))
  const memory = new MemoryTraces()
  const location = new TraceLocation(dir)
  appendSessionTrace('s1', location, {
    at: '2026-12-10T00:00:00.000Z', model: 'm', stage: 'decision', prompt: 'p', output: 'o', finish: 'stop',
    action: 'read', outcome: 'run', repairs: [], promptTokens: 3,
    tokenLogprobs: [{ token: 'a', logprob: -0.5, tokenId: 9 }],
  }, memory)
  appendSessionTrace('s1', location, {
    at: '2026-12-10T00:00:01.000Z', model: 'm', stage: 'step', decision: 'tool read', repairs: [], attempts: 1,
  }, memory)
  await new Promise(resolve => setTimeout(resolve, 20))
  const records = readTrace(join(dir, 's1.jsonl'))
  assert.deepEqual(records[0]!.tokenLogprobs, [{ token: 'a', logprob: -0.5, tokenId: 9 }])
  assert.equal('tokenLogprobs' in records[1]!, false)
  assert.match(readFileSync(join(dir, 's1.jsonl'), 'utf8'), /"tokenLogprobs":\[/)
})
