import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RwkvAdapter } from '../src/adapter.ts'
import { DEFAULT_HARNESS } from '../src/core/agent.ts'
import { rwkvSystemHead } from '../src/core/dsh-prompt.ts'
import { cleanChatText } from '../src/core/prompt.ts'

async function capture(purpose?: string, system?: string, toolNames: 'dsh' | 'trained' = 'dsh') {
  const adapter = new RwkvAdapter(() => ({
    models: [{ id: 'test', model: 'test', backend: 'lightning', baseURL: 'http://localhost' }],
    harness: DEFAULT_HARNESS, toolNames, toolMode: 'mapped', excludeTools: [],
    includeDeveloper: false, loopGuard: true,
  }))
  let prompt = ''
  adapter.client = () => ({
    async generate(request) {
      prompt = request.prompt
      return { text: 'Done.', finish: 'stop' }
    },
  })
  const options = {
    provider: 'rwkv', model: 'test', purpose, system,
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'Session instruction' }] },
      { role: 'user', content: [{ type: 'text', text: 'User input' }] },
    ],
  } as Parameters<RwkvAdapter['stream']>[0]
  for await (const _chunk of adapter.stream(options)) { /* Drain the stream. */ }
  assert.ok(prompt.includes('User input'))
  return prompt
}

test('ordinary DSH conversations keep the pinned head', async () => {
  const prompt = await capture()
  assert.ok(prompt.includes(cleanChatText(rwkvSystemHead('test'))))
  assert.ok(!prompt.includes('Session instruction'))
})

test('auxiliary instructions precede session system text in both naming modes', async () => {
  for (const names of ['dsh', 'trained'] as const) {
    const prompt = await capture('session-title', 'Return only a title', names)
    assert.ok(prompt.includes('Return only a title\nSession instruction'))
    assert.ok(!prompt.includes('You are a coding agent powered by'))
  }
})

test('compaction preserves the session system message without an explicit system string', async () => {
  assert.ok((await capture('compaction')).includes('Session instruction'))
})
