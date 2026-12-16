// Shared Chinese labels and summary formatting for RWKV thinking settings
// used by `RwkvSettings.tsx` and `ModelCard.tsx`.

import { THINKING_SPEC, type ThinkingMode } from '../core/thinking.ts'

export const THINKING_MODE_OPTIONS = [
  ['full', '开启（full）'],
  ['auto', '自适应（auto）'],
  ['empty', '假思考（0 思考）'],
  ['off', '关闭'],
] as const

export const HISTORY_THINK_OPTIONS = [
  ['empty', '历史空思考（老微调推荐）'],
  ['full', '完整思考（裸模/新配方）'],
] as const

export function formatRunThinkingSummary(thinking: ThinkingMode, historyEmptyThink: boolean): string {
  switch (thinking) {
    case 'off':
      return '思考关'
    case 'empty':
      return '假思考（0 思考）'
    case 'auto':
      return historyEmptyThink ? '自适应（历史空思考）' : '自适应（完整思考）'
    case 'full':
      return historyEmptyThink ? '思考开（历史空思考）' : '思考开（完整思考）'
  }
}

export function formatModelThinkingBadge(
  thinking: ThinkingMode | undefined,
  historyEmptyThink: boolean | undefined,
  globalHistoryEmptyThink?: boolean,
): string {
  if (thinking === 'off') return ' · 思考关'
  if (thinking === 'empty') return ' · 假思考（0 思考）'
  const effectiveEmpty = historyEmptyThink ?? globalHistoryEmptyThink
  if (thinking === 'auto') {
    if (effectiveEmpty === true) return ' · 自适应（历史空思考）'
    if (effectiveEmpty === false) return ' · 自适应（完整思考）'
    return ' · 自适应思考'
  }
  if (thinking === 'full') {
    if (historyEmptyThink === true) return ' · 思考开（历史空思考）'
    if (historyEmptyThink === false) return ' · 思考开（完整思考）'
    return ' · 思考开'
  }
  if (historyEmptyThink === true) return ' · 历史空思考'
  if (historyEmptyThink === false) return ' · 完整思考'
  return ''
}

export function thinkingUsesHistoryToggle(thinking: ThinkingMode | undefined): boolean {
  return thinking === undefined ? true : THINKING_SPEC[thinking].emitsReasoning
}
