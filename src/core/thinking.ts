// Single source of truth for RWKV thinking modes and their wire/streaming
// capabilities. Kept free of Node/WASM imports so both backend and browser
// client bundles (`src/client/*`) share the exact same definitions.

export const THINKING_MODES = ['off', 'empty', 'full', 'auto'] as const
export type ThinkingMode = (typeof THINKING_MODES)[number]

export const DEFAULT_THINKING: ThinkingMode = 'full'
export const DEFAULT_HISTORY_EMPTY_THINK = true
export const DEFAULT_KEEP_COMPLETED_TURN_REASONING = false
export const DEFAULT_HISTORY_THINK_MAX_TOKENS = 0

export function isThinkingMode(value: unknown): value is ThinkingMode {
  return typeof value === 'string' && (THINKING_MODES as readonly string[]).includes(value)
}

export type ThinkStreamMode = 'open-think' | 'adaptive-think' | 'closed-withheld' | 'plain-text'

export interface ThinkingSpec {
  /** Whether the model may emit real `<think>...</think>` reasoning (`full` and `auto`). */
  readonly emitsReasoning: boolean
  /** Withheld opening appended after `"Assistant: "` when no prefill/rawPrefix is set. */
  readonly withheldPrefix: '' | '<think' | '<think></think'
  /** Whether a forced `prefill` / `answerStage` retry wraps a `<think>...</think>` tag first. */
  readonly prefillNeedsThinkTag: boolean
  /** Whether post-tool reminders allow thinking (`POST_TOOL_REMINDER_THINK` vs `POST_TOOL_REMINDER`). */
  readonly allowsThinkInReminder: boolean
  /** Streaming mode passed to `ThinkSplitter.forMode`. */
  readonly streamMode: ThinkStreamMode
}

export const THINKING_SPEC: Readonly<Record<ThinkingMode, ThinkingSpec>> = {
  full: {
    emitsReasoning: true,
    withheldPrefix: '<think',
    prefillNeedsThinkTag: true,
    allowsThinkInReminder: true,
    streamMode: 'open-think',
  },
  auto: {
    emitsReasoning: true,
    withheldPrefix: '',
    prefillNeedsThinkTag: false,
    allowsThinkInReminder: true,
    streamMode: 'adaptive-think',
  },
  empty: {
    emitsReasoning: false,
    withheldPrefix: '<think></think',
    prefillNeedsThinkTag: true,
    allowsThinkInReminder: true,
    streamMode: 'closed-withheld',
  },
  off: {
    emitsReasoning: false,
    withheldPrefix: '',
    prefillNeedsThinkTag: false,
    allowsThinkInReminder: false,
    streamMode: 'plain-text',
  },
}
