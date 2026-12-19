// DSH request messages → the harness history. Kept free of DSH runtime
// imports (types only) so it can be tested without a DSH checkout.

import type { RequestMessage } from '@deepseek-ai/dsh-llm'
import type { HistoryItem } from './core/policy.ts'
import type { Args, ToolNames, WireTool } from './core/tools.ts'
import { BUILTIN_MAPPINGS } from './core/tools.ts'

interface BlockLike {
  readonly type: string
  readonly text?: string
  readonly id?: string
  readonly name?: string
  readonly arguments?: string
}

function textOf(content: readonly BlockLike[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && block.text) parts.push(block.text)
    else if (block.type === 'image') parts.push('[image]')
    else if (block.type === 'file') parts.push('[file]')
  }
  return parts.join('\n').trim()
}

function reasoningOf(content: readonly BlockLike[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'reasoning' && block.text) parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function parseArgs(raw: string | undefined): Args {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Args : {}
  } catch {
    return {}
  }
}

interface RuntimeSource {
  readonly kind?: string
  readonly form?: string
  readonly sections?: readonly { readonly name?: string; readonly text?: string }[]
}

interface SystemSectionStateLike {
  readonly name: string
  readonly state: 'active' | 'retired'
  readonly order?: number
  readonly contentIndex?: number
}

interface SystemSource {
  readonly kind?: string
  readonly reset?: boolean
  readonly sections?: readonly SystemSectionStateLike[]
}

interface ActiveSystemSection {
  readonly order: number
  readonly text: string
}

/**
 * Runtime-context sections shown to RWKV: the working directory (path repair
 * reads it too) and the file sandbox policy. Approval policy, the DSH checkout
 * and the Web GUI URL are dropped.
 */
export const RUNTIME_CONTEXT_KEPT: readonly string[] = ['working-directory:current', 'sandbox:policy']

const TIME_SAMPLE = /^Time sampled while preparing turn \d+, step \d+: (\S+)/

/**
 * DSH's time-context reading (`@deepseek-ai/dsh-time-context`) as RWKV sees it:
 * the timestamp only. The browser time-zone line (which asks the model to
 * query the user when no browser zone is known) and the elapsed-time line are
 * dropped. Unrecognised text is kept whole.
 */
export function timeNote(text: string): string {
  const match = TIME_SAMPLE.exec(text)
  return match ? `Current time: ${match[1]}.` : text
}

export interface HistoryOptions {
  /** Include developer messages (DSH context snapshots, instructions) as user notes. */
  readonly includeDeveloper: boolean
  /** Name tools outside the catalog by their trained (default) or DSH names. */
  readonly names?: ToolNames
  /** Drop DSH time-context readings (the date is in the system prompt instead). */
  readonly dropTimeContext?: boolean
}

/**
 * The effective system prompt DSH assembled for this request ('' when absent).
 *
 * DSH 0.3 sends the first prompt as one trimmed text block per section with
 * `source.sections` metadata and appends section deltas/retirements later;
 * older DSH sends one whole-prompt text block. Re-fold active sections in
 * prompt order and join with blank lines (the baseline DSH join), so both
 * formats produce the same model-visible bytes.
 */
export function systemText(messages: readonly RequestMessage[]): string {
  const legacy: string[] = []
  let sections = new Map<string, ActiveSystemSection>()
  let structured = false
  for (const message of messages) {
    if (message.role !== 'system') continue
    const content = message.content as readonly BlockLike[]
    const source = 'source' in message ? message.source as SystemSource | undefined : undefined
    if (source?.sections === undefined) {
      const text = textOf(content)
      if (text !== '') legacy.push(text)
      continue
    }
    structured = true
    if (source.reset === true) {
      sections = new Map()
      legacy.length = 0
    }
    for (const section of source.sections) {
      if (typeof section.name !== 'string' || section.name === '') continue
      if (section.state === 'retired') {
        sections.delete(section.name)
        continue
      }
      if (section.state !== 'active') continue
      const block = typeof section.contentIndex === 'number' ? content[section.contentIndex] : undefined
      const text = block !== undefined && block.type === 'text' ? (block.text ?? '').trim() : ''
      const order = typeof section.order === 'number' && Number.isFinite(section.order) ? section.order : 0
      sections.set(section.name, { order, text })
    }
  }
  const parts = [...legacy]
  if (structured) {
    const active = [...sections.entries()].sort(([nameA, a], [nameB, b]) =>
      a.order - b.order || (nameA < nameB ? -1 : nameA > nameB ? 1 : 0))
    for (const [, section] of active) {
      if (section.text !== '') parts.push(section.text)
    }
  }
  return parts.join('\n\n')
}

/**
 * Converts the provider-neutral DSH history. Tool calls made under DSH names
 * are shown to the model under their RWKV names (the catalog's reverse
 * mapping), so a session switched from another model reads naturally.
 */
export function historyFromMessages(
  messages: readonly RequestMessage[],
  catalog: readonly WireTool[],
  options: HistoryOptions,
): HistoryItem[] {
  const items: HistoryItem[] = []
  const callNames = new Map<string, string>()
  const byDsh = new Map(catalog.map(tool => [tool.dshName, tool]))
  for (const message of messages) {
    const content = message.content as readonly BlockLike[]
    switch (message.role) {
      case 'system':
        break
      case 'developer': {
        const text = textOf(content)
        if (options.includeDeveloper && text) items.push({ kind: 'note', text })
        break
      }
      case 'user': {
        const text = textOf(content)
        if (!text) break
        const source = 'source' in message ? message.source as RuntimeSource | undefined : undefined
        if (source?.kind === 'runtime-context') {
          // DSH's runtime-context snapshot: a note, never the task, and only
          // the sections RWKV can use (the cleared marker has none).
          const kept = (source.sections ?? []).filter(section =>
            typeof section.name === 'string' && RUNTIME_CONTEXT_KEPT.includes(section.name)
            && typeof section.text === 'string')
          if (kept.length > 0) items.push({ kind: 'note', text: kept.map(section => section.text!).join('\n') })
          break
        }
        if (source?.kind === 'time-context') {
          // A clock reading appended before a step: a note, never a new user turn.
          // DSH 0.3 wraps the message text in <system-reminder> but keeps the raw
          // reading in sections[0].text; read that when present.
          if (!options.dropTimeContext) {
            const raw = source.sections?.[0]?.text
            items.push({ kind: 'note', text: timeNote(typeof raw === 'string' && raw !== '' ? raw : text) })
          }
          break
        }
        items.push({ kind: source?.form === 'notice' ? 'note' : 'user', text })
        break
      }
      case 'assistant': {
        const calls = content.filter(block => block.type === 'tool-call')
        const reasoning = reasoningOf(content)
        if (calls.length === 0) {
          const text = textOf(content)
          if (text) items.push({ kind: 'assistant', text, ...(reasoning ? { reasoning } : {}) })
          break
        }
        calls.forEach((call, callIdx) => {
          const dshName = call.name ?? ''
          const args = parseArgs(call.arguments)
          const wire = byDsh.get(dshName)
          const mapping = options.names === 'dsh' ? undefined : BUILTIN_MAPPINGS[dshName]
          const name = wire?.name ?? mapping?.wireName ?? dshName
          const wireArgs = wire ? wire.fromDsh(args) : mapping ? mapping.fromDsh(args) : args
          const id = call.id ?? `call-${items.length}`
          callNames.set(id, name)
          items.push({ kind: 'call', id, name, args: wireArgs, ...(callIdx === 0 && reasoning ? { reasoning } : {}) })
        })
        break
      }
      case 'tool': {
        const id = String(message.toolCallId)
        items.push({
          kind: 'result',
          id,
          name: callNames.get(id) ?? 'tool',
          ok: message.isError !== true,
          text: textOf(content),
        })
        break
      }
    }
  }
  return items
}
