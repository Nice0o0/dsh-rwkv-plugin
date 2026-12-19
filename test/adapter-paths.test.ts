import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { RwkvAdapter } from '../src/adapter.ts'
import { DEFAULT_HARNESS } from '../src/core/agent.ts'

const root = mkdtempSync(join(tmpdir(), 'rwkv-paths-'))
const cwd = join(root, 'ws')
mkdirSync(cwd)
mkdirSync(join(cwd, 'public'))
writeFileSync(join(cwd, 'secret.txt'), 'root')
const spill = mkdtempSync(join(tmpdir(), 'dsh-spill-'))
writeFileSync(join(spill, 'result.txt'), 'result')

for (const [name, args] of [
  ['read', { file_path: join(cwd, 'public', 'secret.txt') }],
  ['read', { file_path: join(root, 'secret.txt') }],
  ['write', { file_path: join(cwd, 'public', 'secret.txt'), content: 'new' }],
  ['edit', { file_path: '/workspace/secret.txt', old_string: 'root', new_string: 'new' }],
  ['read', { file_path: join('/missing', spill, 'result.txt') }],
  ['grep', { path: join('/missing', spill, 'result.txt'), pattern: 'result' }],
] as const) {
  test(`adapter preserves the requested ${name} target: ${JSON.stringify(args)}`, async () => {
    const adapter = new RwkvAdapter(() => ({
      models: [{ id: 'test', model: 'test', backend: 'lightning', baseURL: 'http://localhost' }],
      harness: { ...DEFAULT_HARNESS, thinking: 'auto', outputRepairs: true },
      toolNames: 'dsh', toolMode: 'mapped', excludeTools: [], includeDeveloper: false, loopGuard: true,
    }))
    adapter.client = () => ({
      async generate() {
        return { text: '<tool_call>' + JSON.stringify({ name, arguments: args }) + '</tool_call>', finish: 'stop' }
      },
    })
    const options = {
      provider: 'rwkv', model: 'test',
      messages: [{ role: 'user', content: [{ type: 'text', text: `Current working directory: "${cwd}".` }] }],
      tools: [{ name, description: name, parameters: {
        type: 'object', properties: Object.fromEntries(Object.keys(args).map(key => [key, { type: 'string' }])),
        required: Object.keys(args),
      } }],
    } as Parameters<RwkvAdapter['stream']>[0]
    const calls = []
    for await (const chunk of adapter.stream(options)) {
      if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        calls.push({ name: chunk.block.name, args: JSON.parse(chunk.block.arguments) })
      }
    }
    assert.deepEqual(calls, [{ name, args }])
  })
}
