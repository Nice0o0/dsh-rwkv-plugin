import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { applyTolerantEdit } from '../src/edit-modes/tolerant.ts'
import { EditMissGuard } from '../src/edit-modes/edit-miss-guard.ts'

const args = { file_path: 'a.py', old_string: 'obsolete_original_identifier', new_string: 'new_value' }

function fixture() {
  let text = 'timeout = 30\n'
  let fail = false
  let reads = 0
  const fs = {
    resolve: async (path: string, { cwd }: { cwd: string }) => ({ displayPath: path, targetKey: resolve(cwd, path) }),
    processPath: (target: { targetKey: string }) => target.targetKey,
    readText: async () => {
      reads++
      if (fail) throw new Error('transient read failure')
      return text
    },
  }
  const guard = new EditMissGuard(() => fs)
  let listener!: (exec: unknown, next: () => Promise<unknown>) => Promise<{ isError: boolean }>
  applyTolerantEdit({
    on: (_: string, fn: typeof listener) => { listener = fn },
    get: (name: string) => name === 'workingDirectory' ? { ensure: async () => '/ws' } : fs,
  }, {
    providers: () => ['rwkv'], enabled: () => true, outputRepairs: () => true,
    syntaxGuard: () => false, missGuard: () => guard,
  })
  const submit = (input = args) => listener({
    name: 'edit', arguments: input, agent: { options: { provider: 'rwkv' }, session: { header: { id: 's' } } },
  }, async () => ({ isError: false }))
  return { guard, submit, set: (value: string) => { text = value }, fail: () => { fail = true }, reads: () => reads }
}

test('only an unchanged miss is blocked, even after reread or changing the replacement', async () => {
  const f = fixture()
  assert.ok((await f.submit()).isError)
  const check = (patch = {}) => f.guard.unchanged('s', { ...args, ...patch }, '/ws')
  assert.equal(await check({ old_string: 'timeout = 30' }), false)
  assert.equal(await check({ replace_all: true }), false)
  assert.equal(await f.guard.unchanged('other', args, '/ws'), false)
  assert.equal(await f.guard.unchanged('s', args, '/other'), false)
  assert.equal(f.reads(), 1)
  assert.equal(await check(), true)
  assert.equal(await check({ file_path: '/ws/a.py', new_string: 'another_value' }), true)
  f.set('timeout = 31\n')
  assert.equal(await check(), false)
  f.set(args.old_string)
  assert.equal((await f.submit()).isError, false)
  assert.equal(await check(), false)
})

test('ambiguous edits, transient failures and session cleanup do not poison retries', async () => {
  const f = fixture()
  f.set(args.old_string + '\n' + args.old_string)
  assert.ok((await f.submit()).isError)
  assert.equal(await f.guard.unchanged('s', args, '/ws'), false)
  f.set('different text')
  assert.ok((await f.submit()).isError)
  assert.equal(await f.guard.unchanged('s', args, '/ws'), true)
  f.guard.clear('s')
  assert.equal(await f.guard.unchanged('s', args, '/ws'), false)
  assert.ok((await f.submit()).isError)
  f.fail()
  assert.equal(await f.guard.unchanged('s', args, '/ws'), false)
  await assert.rejects(f.guard.unchanged('s', args, '/ws', AbortSignal.abort()), { name: 'AbortError' })
})
