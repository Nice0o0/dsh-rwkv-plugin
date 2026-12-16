// Exact RWKV World token counts.
//
// One process-wide tokenizer over the vendored rwkv-tokenizer WASM (CJS glue,
// see vendor/rwkv-tokenizer/NOTICE.md). The vocabulary is the same one
// rwkv-tokenizer-go counts with, so budgets and every token number reported
// for training data / evaluations share one unit.
//
// The WASM is loaded lazily on the first count: 2.3 MB read plus instantiation,
// about 5 ms, once per process. Nothing here imports the DSH runtime, so the
// pipeline's teacher plugin can mount the same code.

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

interface WorldTokenizer {
  encode(text: string): Uint16Array
  decode(ids: Uint16Array): string
  vocab_size(): number
}

let cached: WorldTokenizer | undefined

/**
 * The package root, one level above both `src/` (pipeline imports the source)
 * and `lib/index.js` (DSH loads the bundle), so `vendor/` resolves the same way
 * in both.
 */
function load(): WorldTokenizer {
  const require = createRequire(import.meta.url)
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const module = require(join(root, 'vendor/rwkv-tokenizer/rwkv_tokenizer.js')) as {
    WorldTokenizer: new () => WorldTokenizer
  }
  return new module.WorldTokenizer()
}

/** Exact RWKV World token ids for `text`. */
export function encodeTokens(text: string): Uint16Array {
  cached ??= load()
  return cached.encode(text)
}

/** Decode RWKV World token ids back to UTF-8 text. */
export function decodeTokens(ids: Uint16Array): string {
  cached ??= load()
  return cached.decode(ids)
}

/** Exact number of RWKV World tokens `text` encodes to. */
export function countTokens(text: string): number {
  return encodeTokens(text).length
}

/**
 * Deterministically truncate `text` to at most `maxTokens` RWKV World tokens
 * keeping ~60% head and ~40% tail joined by `separator`.
 *
 * Cuts only on valid RWKV token boundaries and backs off up to 3 tokens at the
 * cut edge if a multi-byte UTF-8 sequence was split across byte-level tokens
 * (avoiding U+FFFD replacement characters and mid-word subword corruption).
 */
export function truncateTokensHeadTail(text: string, maxTokens: number, separator = ' ... '): string {
  if (maxTokens <= 0) return text
  const ids = encodeTokens(text)
  if (ids.length <= maxTokens) return text

  const decodeHead = (len: number): string => {
    let n = len
    while (n > 0) {
      const s = decodeTokens(ids.subarray(0, n))
      if (!s.endsWith('\uFFFD')) return s
      n--
    }
    return ''
  }

  const decodeTail = (len: number): string => {
    let n = len
    while (n > 0) {
      const s = decodeTokens(ids.subarray(ids.length - n))
      if (!s.startsWith('\uFFFD')) return s
      n--
    }
    return ''
  }

  const sepTokens = encodeTokens(separator).length
  const keep = maxTokens - sepTokens
  if (keep <= 1) {
    return decodeHead(maxTokens).trimEnd()
  }
  const headLen = Math.max(1, Math.floor(keep * 0.6))
  const tailLen = Math.max(1, keep - headLen)
  const head = decodeHead(headLen).trimEnd()
  const tail = decodeTail(tailLen).trimStart()
  if (head === '' && tail === '') return ''
  if (head === '') return tail
  if (tail === '') return head
  return `${head}${separator}${tail}`
}

/** Vocabulary size of the vendored tokenizer (65,530 = rwkv_vocab_v20230424). */
export function vocabSize(): number {
  cached ??= load()
  return cached.vocab_size()
}
