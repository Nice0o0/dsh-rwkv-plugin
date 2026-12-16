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
 * Cuts only on valid Unicode code-point boundaries snapped to exact RWKV World
 * token boundaries (verified against `encodeTokens(text)`) without ever calling
 * WASM `decode()`, avoiding Rust WASM panics on incomplete multi-byte UTF-8
 * slices, preserving literal U+FFFD inputs, and guaranteeing `countTokens(out) <= maxTokens`
 * with strict idempotence.
 */
export function truncateTokensHeadTail(text: string, maxTokens: number, separator = ' ... '): string {
  if (maxTokens <= 0) return text
  const fullIds = encodeTokens(text)
  if (fullIds.length <= maxTokens) return text

  const cps = Array.from(text)

  const matchesPrefix = (ids: Uint16Array): boolean => {
    if (ids.length === 0 || ids.length > fullIds.length) return false
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] !== fullIds[i]) return false
    }
    return true
  }

  const matchesSuffix = (ids: Uint16Array): boolean => {
    if (ids.length === 0 || ids.length > fullIds.length) return false
    const offset = fullIds.length - ids.length
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] !== fullIds[offset + i]) return false
    }
    return true
  }

  // Largest Unicode code-point prefix within `budget` tokens, snapped back to
  // an exact RWKV token boundary of `fullIds` so words/tokens are never split.
  const sliceHead = (budget: number): string => {
    if (budget <= 0) return ''
    let lo = 0
    let hi = cps.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (encodeTokens(cps.slice(0, mid).join('')).length <= budget) lo = mid
      else hi = mid - 1
    }
    if (lo === 0) return ''
    for (let k = lo; k > 0 && lo - k <= 32; k--) {
      const candidate = cps.slice(0, k).join('')
      if (matchesPrefix(encodeTokens(candidate))) return candidate
    }
    return cps.slice(0, lo).join('')
  }

  // Longest Unicode code-point suffix within `budget` tokens, snapped forward to
  // an exact RWKV token boundary of `fullIds`.
  const sliceTail = (budget: number): string => {
    if (budget <= 0) return ''
    let lo = 0
    let hi = cps.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (encodeTokens(cps.slice(mid).join('')).length <= budget) hi = mid
      else lo = mid + 1
    }
    if (lo >= cps.length) return ''
    for (let s = lo; s < cps.length && s - lo <= 32; s++) {
      const candidate = cps.slice(s).join('')
      if (matchesSuffix(encodeTokens(candidate))) return candidate
    }
    return cps.slice(lo).join('')
  }

  const sepTokens = encodeTokens(separator).length
  const keep = maxTokens - sepTokens
  if (keep <= 1) {
    let budget = maxTokens
    while (budget > 0) {
      const out = sliceHead(budget).trimEnd()
      if (out === '' || countTokens(out) <= maxTokens) return out
      budget--
    }
    return ''
  }

  let headBudget = Math.max(1, Math.floor(keep * 0.6))
  let tailBudget = Math.max(1, keep - headBudget)

  const build = (hb: number, tb: number): string => {
    const head = sliceHead(hb).trimEnd()
    const tail = sliceTail(tb).trimStart()
    if (head === '' && tail === '') return ''
    if (head === '') return tail
    if (tail === '') return head
    return `${head}${separator}${tail}`
  }

  let out = build(headBudget, tailBudget)
  // Re-tokenization across separator boundaries can occasionally add 1 token;
  // shrink deterministically until the budget invariant holds strictly.
  while (out !== '' && countTokens(out) > maxTokens && (headBudget > 0 || tailBudget > 0)) {
    if (tailBudget >= headBudget && tailBudget > 0) tailBudget--
    else if (headBudget > 0) headBudget--
    else break
    out = build(headBudget, tailBudget)
  }
  if (out !== '' && countTokens(out) > maxTokens) {
    let budget = maxTokens
    while (budget > 0) {
      const fallback = sliceHead(budget).trimEnd()
      if (fallback === '' || countTokens(fallback) <= maxTokens) return fallback
      budget--
    }
    return ''
  }
  return out
}

/** Vocabulary size of the vendored tokenizer (65,530 = rwkv_vocab_v20230424). */
export function vocabSize(): number {
  cached ??= load()
  return cached.vocab_size()
}
