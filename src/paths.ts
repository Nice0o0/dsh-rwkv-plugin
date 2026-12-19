import type { HistoryItem } from './core/policy.ts'

const CWD_PATTERN = /Current working directory: "([^"]+)"/

/** The working directory DSH last announced in its runtime-context message. */
export function runtimeCwd(history: readonly HistoryItem[]): string | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const item = history[index]!
    if (item.kind !== 'user' && item.kind !== 'note') continue
    const match = CWD_PATTERN.exec(item.text)
    if (match) return match[1]
  }
  return undefined
}
