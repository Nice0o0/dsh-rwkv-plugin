import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [pack] = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
assert.equal(pack.name, 'dsh-rwkv-plugin')
assert.equal(pack.version, manifest.version)
const files = new Set(pack.files.map(file => file.path))
for (const path of [...Object.values(manifest.exports), manifest.dsh.bundle.patch, 'vendor/rwkv-tokenizer/rwkv_tokenizer_bg.wasm']) {
  assert.ok(files.has(path.replace(/^\.\//, '')), 'Missing from npm package: ' + path)
}
for (const path of files) assert.doesNotMatch(path, /^(?:traces|node_modules|\.github|test)\//)
console.log(pack.filename, pack.integrity)
