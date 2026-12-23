// Dynamic capability mounting card for `RwkvSettings.tsx`:
// configures the optional capability catalog JSON, routing policy, optional
// router-stage mount, and checks live availability against `/api/rwkv/catalog`.

import { useCallback, useEffect, useState } from 'react'
import { DIRECTIVE_HELP } from '../core/directives.ts'
import { Check, ComboInput, EditorActions, Field, NumberInput, same, TextInput } from './fields.tsx'

export interface MountingSettings {
  catalogPath: string
  routeEveryMessage: boolean
  routeOnTopicShift: boolean
  topicShiftThreshold: number
  refreshEveryMessages: number
  routerStateId: string
  routerAdapterId: string
}

export const MOUNTING_DEFAULTS: MountingSettings = {
  catalogPath: '',
  routeEveryMessage: false,
  routeOnTopicShift: true,
  topicShiftThreshold: 0.05,
  refreshEveryMessages: 0,
  routerStateId: '',
  routerAdapterId: '',
}

const MOUNTING_FIELDS = Object.keys(MOUNTING_DEFAULTS) as (keyof MountingSettings)[]

interface CatalogSummary {
  path: string
  cards: { id: string; name: string; ready: boolean; reason?: string }[]
  stateIds?: string[]
  adapterIds?: string[]
  error?: string
}

const CATALOG_ROUTE = '/api/rwkv/catalog'

function mountingSummary(settings: MountingSettings): string {
  const path = settings.catalogPath.trim()
  if (path === '') return '未启用（默认关闭，对原路径零影响）'
  const parts: string[] = [path.split(/[/\\]/).pop() || path]
  if (settings.routeEveryMessage) parts.push('每条消息重路由')
  else if (settings.routeOnTopicShift) parts.push('话题切换重路由')
  else parts.push('首条路由后沿用')
  if (settings.refreshEveryMessages > 0) parts.push(`每 ${settings.refreshEveryMessages} 条刷新`)
  return parts.join(' · ')
}

/**
 * Mounted only while `editing` is true (matching `RunEditor` in `RwkvSettings.tsx`),
 * so parent re-renders with freshly normalized settings objects never wipe the
 * user's unsaved draft.
 */
function MountingEditor(props: {
  initial: MountingSettings
  disabled: boolean
  onCancel: () => void
  onSave: (next: MountingSettings) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<MountingSettings>(props.initial)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>()
  const [summary, setSummary] = useState<CatalogSummary | undefined>()
  const [catalogError, setCatalogError] = useState<string | undefined>()
  const [loadingCatalog, setLoadingCatalog] = useState(false)

  const loadCatalog = useCallback(async (signal?: AbortSignal) => {
    setLoadingCatalog(true)
    setCatalogError(undefined)
    try {
      const response = await fetch(CATALOG_ROUTE, { credentials: 'same-origin', ...signal ? { signal } : {} })
      const body = await response.json() as CatalogSummary & { error?: string }
      if (signal?.aborted) return
      if (!response.ok) {
        setCatalogError(body.error ?? `HTTP ${response.status}`)
        setSummary(undefined)
      } else {
        setSummary(body)
      }
    } catch (cause) {
      if (signal?.aborted) return
      setCatalogError(cause instanceof Error ? cause.message : String(cause))
      setSummary(undefined)
    } finally {
      if (!signal?.aborted) setLoadingCatalog(false)
    }
  }, [])

  const savedCatalogPath = props.initial.catalogPath
  useEffect(() => {
    const abort = new AbortController()
    void loadCatalog(abort.signal)
    return () => abort.abort()
  }, [savedCatalogPath, loadCatalog])

  const update = (patch: Partial<MountingSettings>) => {
    setDraft(current => ({ ...current, ...patch }))
    setFailure(undefined)
  }

  const disabled = props.disabled || busy
  const isDefault = MOUNTING_FIELDS.every(field => same(draft[field], MOUNTING_DEFAULTS[field]))
  const readyCount = summary?.cards.filter(card => card.ready).length ?? 0
  const totalCount = summary?.cards.length ?? 0

  const save = async () => {
    setBusy(true)
    try {
      const ok = await props.onSave({
        ...draft,
        catalogPath: draft.catalogPath.trim(),
        routerStateId: draft.routerStateId.trim(),
        routerAdapterId: draft.routerAdapterId.trim(),
      })
      if (!ok) setFailure('Host 没有接受这份配置，草稿已保留')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rwkv-editor">
      <div className="rwkv-block-head">
        <span className="rwkv-label">能力卡片目录（仅 rwkv_lightning / RWKV-Infer4CUDA 生效）</span>
        <button
          type="button" className="rwkv-link" disabled={disabled || isDefault}
          onClick={() => { update(MOUNTING_DEFAULTS); setResetKey(key => key + 1) }}
        >恢复默认</button>
      </div>

      <Field
        label="catalogPath（能力卡片 JSON 路径）"
        wide
        hint="留空 = 完全关闭动态挂载（默认，对原路径零影响，也不拦截 @ 前缀）；填绝对路径后启用按请求路由与消息开头 @ 指令。"
      >
        <TextInput
          value={draft.catalogPath}
          disabled={disabled}
          placeholder="/path/to/capabilities.json（留空关闭）"
          onChange={value => update({ catalogPath: value })}
        />
      </Field>

      <div className="rwkv-block">
        <div className="rwkv-block-head">
          <span className="rwkv-hint">
            {catalogError !== undefined
              ? `无法读取能力状态：${catalogError}`
              : summary === undefined
                ? (loadingCatalog ? '正在检查服务端库存…' : '尚未检查')
                : summary.path === ''
                  ? `未配置目录（服务端当前有 ${summary.adapterIds?.length ?? 0} 个 adapter、${summary.stateIds?.length ?? 0} 个 state）`
                  : `已保存目录：可挂载 ${readyCount} / ${totalCount} 个能力${summary.error ? `（${summary.error}）` : ''}`}
          </span>
          <button
            type="button" className="rwkv-btn rwkv-secondary rwkv-small"
            disabled={loadingCatalog}
            onClick={() => { void loadCatalog() }}
          >{loadingCatalog ? '刷新中…' : '刷新状态'}</button>
        </div>
        {summary !== undefined && summary.cards.length > 0 ? (
          <div className="rwkv-counts">
            {summary.cards.map(card => (
              <span key={card.id} className="rwkv-count" title={card.reason ?? '就绪'}>
                {card.name}（{card.id}）<b>{card.ready ? '就绪' : '不可用'}</b>
                {card.reason ? <span className="rwkv-hint">{card.reason}</span> : null}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="rwkv-checks">
        <Check
          label="每条用户消息都重新路由（routeEveryMessage）"
          checked={draft.routeEveryMessage}
          disabled={disabled}
          onChange={value => update({ routeEveryMessage: value })}
        />
        <Check
          label="检测到话题切换时自动重新路由（routeOnTopicShift）"
          checked={draft.routeOnTopicShift}
          disabled={disabled}
          onChange={value => update({ routeOnTopicShift: value })}
        />
      </div>

      <div className="rwkv-grid">
        <Field label="话题切换相似度阈值" hint="低于此值（0–1，默认 0.05）视为新话题并重路由">
          <NumberInput
            key={`threshold-${resetKey}`}
            value={draft.topicShiftThreshold}
            disabled={disabled}
            onChange={value => update({ topicShiftThreshold: value ?? MOUNTING_DEFAULTS.topicShiftThreshold })}
          />
        </Field>
        <Field label="每 N 条消息强制刷新路由" hint="0 = 关闭定期重路由">
          <NumberInput
            key={`refresh-${resetKey}`}
            value={draft.refreshEveryMessages}
            disabled={disabled}
            onChange={value => update({ refreshEveryMessages: Math.max(0, Math.round(value ?? 0)) })}
          />
        </Field>
      </div>

      <div className="rwkv-grid">
        <Field label="路由阶段挂载 State（可选）" hint="留空 = 用裸基模做路由判断">
          <ComboInput
            value={draft.routerStateId}
            options={summary?.stateIds ?? []}
            disabled={disabled}
            placeholder="留空（裸基模）"
            onChange={value => update({ routerStateId: value })}
          />
        </Field>
        <Field label="路由阶段挂载 Adapter（可选）" hint="留空 = 用裸基模做路由判断">
          <ComboInput
            value={draft.routerAdapterId}
            options={summary?.adapterIds ?? []}
            disabled={disabled}
            placeholder="留空（裸基模）"
            onChange={value => update({ routerAdapterId: value })}
          />
        </Field>
      </div>

      <div className="rwkv-block">
        <span className="rwkv-block-title">消息开头一次性指令（启用目录后可用，跳过路由，仅对当条消息生效）</span>
        <p className="rwkv-hint">
          {DIRECTIVE_HELP.map(item => `${item.syntax}（${item.meaning}）`).join(' · ')}
        </p>
      </div>

      <EditorActions error={failure} busy={busy} canSave={!disabled} onCancel={props.onCancel} onSave={() => { void save() }} />
    </div>
  )
}

export function MountingCard(props: {
  settings: MountingSettings
  editing: boolean
  disabled: boolean
  onEdit: () => void
  onCancel: () => void
  onSave: (next: MountingSettings) => Promise<boolean>
}) {
  return (
    <div className="rwkv-card">
      <div className="rwkv-head">
        <span className="rwkv-identity"><span className="rwkv-name">能力卡片与按请求路由</span></span>
        <span className="rwkv-meta">{mountingSummary(props.settings)}</span>
        <span className="rwkv-actions">
          {props.editing ? null : (
            <button type="button" className="rwkv-btn rwkv-secondary rwkv-small" disabled={props.disabled} onClick={props.onEdit}>编辑</button>
          )}
        </span>
      </div>
      {props.editing ? (
        <MountingEditor
          initial={props.settings}
          disabled={props.disabled}
          onCancel={props.onCancel}
          onSave={props.onSave}
        />
      ) : null}
    </div>
  )
}
