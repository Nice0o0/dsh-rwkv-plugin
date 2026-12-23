// Directives a user can type at the start of a message to override the router
// for one request. Stripped before routing and before the prompt reaches the
// model; one-shot so the session mount stays untouched afterwards.
//
// Syntax (all optional, any order, space separated at the very start):
//
//   @mount:svg-graphics      mount that capability card
//   @state:state-01a2...     mount that uploaded state; `@state:` clears it
//   @adapter:svg-final       mount that registered adapter; `@adapter:` clears it
//   @scale:0.3               override the adapter scale
//   @unmount                 mount nothing for this message (bare base model)
//
// Pure module: parsing and rendering are testable without a host.

/** One parsed directive, in the order it appeared. */
export type Directive =
  | { readonly kind: 'card'; readonly id: string }
  | { readonly kind: 'state'; readonly id: string | undefined }
  | { readonly kind: 'adapter'; readonly id: string | undefined }
  | { readonly kind: 'scale'; readonly value: number }
  | { readonly kind: 'unmount' }

export interface ParsedMessage {
  /** The message with every leading directive removed, ready to route and execute. */
  readonly text: string
  /** Directives in order of appearance; empty for an ordinary message. */
  readonly directives: readonly Directive[]
  /** Why a directive was ignored, for the trace. */
  readonly warnings: readonly string[]
}

/** `@keyword:value` or `@keyword`, only at the start of the message. */
const DIRECTIVE = /^\s*@([a-z]+)(?::(\S*))?/i

/**
 * Strips the leading directive run from a message. Only the leading run is
 * scanned so mid-sentence `@state:` prose and DSH `@path` tokens stay intact.
 */
export function parseDirectives(message: string): ParsedMessage {
  const directives: Directive[] = []
  const warnings: string[] = []
  let rest = message
  for (;;) {
    const match = DIRECTIVE.exec(rest)
    if (match === null) break
    const keyword = match[1]!.toLowerCase()
    const rawValue = match[2]
    const value = rawValue === undefined ? undefined : rawValue.trim()
    switch (keyword) {
      case 'mount':
      case 'card':
      case 'capability': {
        if (value === undefined || value === '') {
          warnings.push(`@${keyword}: 缺少能力 id`)
          break
        }
        directives.push({ kind: 'card', id: value })
        break
      }
      case 'state': {
        directives.push({ kind: 'state', id: value === '' ? undefined : value })
        break
      }
      case 'adapter': {
        directives.push({ kind: 'adapter', id: value === '' ? undefined : value })
        break
      }
      case 'scale': {
        const parsed = Number(value)
        if (value === undefined || !Number.isFinite(parsed)) {
          warnings.push(`@scale: 需要一个数字，收到 ${JSON.stringify(value ?? '')}`)
          break
        }
        directives.push({ kind: 'scale', value: parsed })
        break
      }
      case 'unmount':
      case 'none': {
        directives.push({ kind: 'unmount' })
        break
      }
      default:
        // Not a directive this plugin owns: stop scanning and keep any valid
        // directives already parsed, leaving the unknown `@token` (e.g. DSH's
        // `@path` references) intact in the message text.
        return { text: rest.trim(), directives, warnings }
    }
    rest = rest.slice(match[0].length)
    if (rest.trim() === '') break
  }
  return { text: rest.trim(), directives, warnings }
}

/** What the directives ask for, in the shape the mount layer needs. */
export interface DirectiveMount {
  readonly stateId?: string
  readonly adapterId?: string
  readonly adapterScale?: number
  /** A card to mount instead of asking the router. */
  readonly cardId?: string
  /** True when the message asked for nothing to be mounted. */
  readonly none: boolean
}

/** Folds the directives into one mount request; later values win. */
export function directiveMount(directives: readonly Directive[]): DirectiveMount | undefined {
  if (directives.length === 0) return undefined
  let cardId: string | undefined
  let stateId: string | undefined
  let adapterId: string | undefined
  let adapterScale: number | undefined
  let none = false
  let stateMentioned = false
  let adapterMentioned = false
  for (const directive of directives) {
    switch (directive.kind) {
      case 'card':
        cardId = directive.id
        break
      case 'state':
        stateId = directive.id
        stateMentioned = true
        break
      case 'adapter':
        adapterId = directive.id
        adapterMentioned = true
        break
      case 'scale':
        adapterScale = directive.value
        break
      case 'unmount':
        none = true
        break
    }
  }
  if (none) return { none: true }
  return {
    none: false,
    ...cardId === undefined ? {} : { cardId },
    ...stateMentioned && stateId !== undefined ? { stateId } : {},
    ...adapterMentioned && adapterId !== undefined ? { adapterId } : {},
    ...adapterScale === undefined ? {} : { adapterScale },
    ...stateMentioned && stateId === undefined ? { stateId: '' } : {},
    ...adapterMentioned && adapterId === undefined ? { adapterId: '' } : {},
  }
}

/** The directive vocabulary, for the settings page. */
export const DIRECTIVE_HELP: readonly { readonly syntax: string; readonly meaning: string }[] = [
  { syntax: '@mount:<能力 id>', meaning: '这次消息挂载指定能力卡，跳过路由判断' },
  { syntax: '@state:<state id>', meaning: '直接挂载这个初始 state；写成 @state: 表示清空' },
  { syntax: '@adapter:<adapter id>', meaning: '直接挂载这个 adapter；写成 @adapter: 表示清空' },
  { syntax: '@scale:<数字>', meaning: '覆盖 adapter 的有效缩放' },
  { syntax: '@unmount', meaning: '这次消息什么都不挂，走裸基模' },
]
