// Per-session mount dispatch: when to route, what is currently mounted, and
// when a topic change invalidates the mount.
//
// Routing costs one extra generation on the bare base model, and switching the
// mount invalidates the server's prefix cache for the session, so the default is
// "route once per session and keep it".
//
// Pure module: inputs in, decision out, no clock and no I/O.

import type { CapabilityCard } from './cards.ts'

export type RouteTrigger =
  | 'first'
  | 'cleared'
  | 'explicit'
  | 'topic-shift'
  | 'mount-unavailable'
  | 'retry'
  | 'keep'

export interface SessionMountState {
  /** Card id currently mounted; absent means the bare base model. */
  readonly cardId?: string
  /** The user message that drove the last route, used for topic-shift detection. */
  readonly routedOn?: string
  /** The last route declined on purpose, so this is a sticky "no capability" choice. */
  readonly declined?: boolean
  /** The last route failed (backend error), so it is worth retrying. */
  readonly failed?: boolean
  /** How many times this session has routed. */
  readonly routes?: number
  /** How many messages have been kept since the last route decision. */
  readonly messagesSinceRoute?: number
}

export interface RoutePolicy {
  /** Route every user message instead of keeping the mount. */
  readonly always?: boolean
  /** Re-route when the new message looks like a different topic. */
  readonly onTopicShift?: boolean
  /** Jaccard similarity of content bigrams below which a message counts as a new topic. */
  readonly topicShiftThreshold?: number
  /** Route again after this many kept messages; 0 disables. */
  readonly refreshEvery?: number
}

export const DEFAULT_ROUTE_POLICY: Required<Pick<RoutePolicy, 'topicShiftThreshold'>> & RoutePolicy = {
  topicShiftThreshold: 0.05,
}

const CAPABILITY_WORD = '(?:能力|模式|adapter|state|mode|capability)'
const EXPLICIT_SWITCH = [
  new RegExp(`(?:switch|change|swap)\\s+(?:to|into)\\s+[^\\n]{0,40}?${CAPABILITY_WORD}`, 'i'),
  new RegExp(`(?:use|mount|load)\\s+(?:the\\s+)?${CAPABILITY_WORD}`, 'i'),
  new RegExp(`(?:换成|切换到|改用|换上|挂载|挂上)[^\\n]{0,24}?${CAPABILITY_WORD}`),
]

export function isExplicitSwitch(text: string): boolean {
  return EXPLICIT_SWITCH.some(pattern => pattern.test(text))
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'this', 'that', 'these', 'those', 'is', 'are', 'was', 'were',
  'be', 'been', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'as', 'it', 'its', 'you', 'your', 'i',
  'we', 'they', 'he', 'she', 'please', 'can', 'could', 'would', 'should', 'will', 'do', 'does', 'did', 'have', 'has',
  '的', '了', '是', '在', '和', '与', '或', '我', '你', '他', '她', '它', '这', '那', '请', '把', '给', '用', '一个',
])

function contentTokens(text: string): string[] {
  const tokens: string[] = []
  const latin = text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []
  for (const word of latin) {
    if (!STOPWORDS.has(word)) tokens.push(word)
  }
  const cjk = text.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const run of cjk) {
    if (run.length === 1) {
      if (!STOPWORDS.has(run)) tokens.push(run)
      continue
    }
    for (let index = 0; index + 1 < run.length; index++) tokens.push(run.slice(index, index + 2))
  }
  return tokens
}

/** Jaccard similarity over content-token sets; 0 when either side is empty. */
export function topicSimilarity(left: string, right: string): number {
  const a = new Set(contentTokens(left))
  const b = new Set(contentTokens(right))
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) {
    if (b.has(token)) shared++
  }
  return shared / (a.size + b.size - shared)
}

const FILLER = new Set([
  '好的', '好', '好呀', '好吧', '嗯', '嗯嗯', '哦', '喔', '行', '可以', '谢谢', '多谢', '感谢',
  '明白了', '明白', '知道了', '懂了', '收到', '对的', '是的', '没错', '继续', '然后呢',
  '你好', '您好', '在吗', '在不在', '嗨', '哈喽', '早', '早安', '晚安',
  '没事', '没关系', '不客气', '辛苦了', '再见', '拜拜',
  'ok', 'okay', 'k', 'thanks', 'thank you', 'thx', 'ty', 'yes', 'no', 'yeah', 'yep', 'nope',
  'hi', 'hello', 'hey', 'sure', 'got it', 'i see', 'cool', 'nice', 'great', 'good',
  'bye', 'goodbye', 'continue', 'go on', 'and', 'then',
])

export function isFillerMessage(text: string): boolean {
  const normalised = text
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[!-/:-@[-`{-~\u3001-\u303f\uff01-\uff5e…—－]/g, '')
    .trim()
  if (normalised === '') return true
  if (normalised.length > 12) return false
  if (FILLER.has(normalised)) return true
  return normalised.split(' ').every(segment =>
    FILLER.has(segment) || [...segment].every(char => FILLER.has(char)))
}

const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g

/** The user's own words from a message: `<system-reminder>` notes removed. */
export function userWords(text: string): string {
  return text
    .replace(SYSTEM_REMINDER, '')
    .replace(/<system-reminder>[\s\S]*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface DispatchInput {
  readonly state: SessionMountState
  readonly policy: RoutePolicy
  readonly text: string
  readonly available: readonly string[]
  readonly mountedCard?: CapabilityCard
}

export interface DispatchResult {
  readonly trigger: RouteTrigger
  readonly route: boolean
}

export function dispatchRoute(input: DispatchInput): DispatchResult {
  const { state, policy, text, available, mountedCard } = input
  if (state.failed === true) return { trigger: 'retry', route: true }
  if (state.cardId !== undefined && !available.includes(state.cardId)) {
    return { trigger: 'mount-unavailable', route: true }
  }
  // Keep an existing mount (or sticky decline) across brief acknowledgements
  // ("继续", "好的", "ok"): routing a filler always declines, so letting
  // topic-shift / refreshEvery / always re-route on filler would unmount an
  // active capability mid-task.
  if ((state.cardId !== undefined || state.declined === true) && isFillerMessage(text)) {
    return { trigger: 'keep', route: false }
  }
  if (policy.always === true) return { trigger: state.cardId === undefined ? 'first' : 'explicit', route: true }
  if (isExplicitSwitch(text)) return { trigger: 'explicit', route: true }
  if (state.cardId === undefined && state.declined !== true) {
    return { trigger: state.routedOn === undefined ? 'first' : 'cleared', route: true }
  }
  const every = policy.refreshEvery ?? 0
  const sinceRoute = state.messagesSinceRoute ?? state.routes ?? 0
  if (every > 0 && sinceRoute >= every) return { trigger: 'retry', route: true }
  if (policy.onTopicShift === true && state.routedOn !== undefined) {
    const threshold = policy.topicShiftThreshold ?? DEFAULT_ROUTE_POLICY.topicShiftThreshold
    const topic = mountedCard === undefined
      ? state.routedOn
      : `${state.routedOn} ${mountedCard.name} ${mountedCard.description} ${(mountedCard.tags ?? []).join(' ')}`
    if (topicSimilarity(text, topic) < threshold) return { trigger: 'topic-shift', route: true }
  }
  return { trigger: 'keep', route: false }
}

/** Folds a route outcome into the session state. */
export function applyRouteResult(
  previous: SessionMountState,
  decision: { readonly card?: CapabilityCard; readonly via: string; readonly routedOn: string },
): SessionMountState {
  const routes = (previous.routes ?? 0) + 1
  if (decision.via === 'failed') {
    return { ...previous, routedOn: decision.routedOn, routes, messagesSinceRoute: 0, failed: true }
  }
  if (decision.card === undefined) {
    return { routedOn: decision.routedOn, declined: true, routes, messagesSinceRoute: 0 }
  }
  return { cardId: decision.card.id, routedOn: decision.routedOn, routes, messagesSinceRoute: 0 }
}

/** Records a message that kept the existing mount (or sticky decline) without re-routing. */
export function recordKeptMessage(previous: SessionMountState): SessionMountState {
  return { ...previous, messagesSinceRoute: (previous.messagesSinceRoute ?? 0) + 1 }
}

/** The state after an explicit clear, so the next message routes again. */
export function clearedState(previous: SessionMountState): SessionMountState {
  return { routedOn: previous.routedOn, routes: previous.routes }
}
