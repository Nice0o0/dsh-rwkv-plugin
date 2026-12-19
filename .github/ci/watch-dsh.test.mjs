import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compare, notify } from './watch-dsh.mjs'

const manifest = 'abc\tpackage.json\0'
test('DSH monitor detects modified, added and removed inputs while ignoring unrelated files', () => {
  const before = manifest + 'a\tpackages/core/system-prompt/src/index.ts\0b\tpackages/fs/tool-fs/src/read.ts\0'
  const after = manifest + 'c\tpackages/core/system-prompt/src/index.ts\0d\tscripts/build.ts\0'
  const { changes, key } = compare(before, after)
  assert.deepEqual(changes.map(c => [c.before, c.after]), [['a', 'c'], ['b', undefined], [undefined, 'd']])
  assert.equal(key, compare(before, after + 'e\tREADME.md\0').key)
  assert.notEqual(key, compare(before, after.replace('c\tpackages', 'z\tpackages')).key)
  assert.equal(compare(after, after).changes.length, 0)
  assert.throws(() => compare(before, ''), /manifest/)
})

test('DSH alerts mention the owner once per change and ignore spoofed issues', () => {
  const issues = [{ title: 'DSH 上游兼容性检查', user: { login: 'other' } }]
  const comments = []
  function api(path, data) {
    const list = path.includes('/comments') ? comments : issues
    if (!data) return [list]
    const item = { ...data, user: { login: 'github-actions[bot]' }, number: 2 }
    list.push(item)
    return item
  }
  for (const key of ['one', 'one', 'two', 'two']) notify(api, 'report', key)
  assert.equal(issues.length, 2)
  assert.equal(comments.length, 1)
  assert.match(issues[1].body, /@No-22-Github/)
  assert.match(comments[0].body, /dsh-watch:two/)
})
