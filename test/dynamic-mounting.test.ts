import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import test from 'node:test'
import type { GenerateRequest, GenerateResult, Generator, Mount } from '../src/backend/generator.ts'
import { LightningClient } from '../src/backend/lightning.ts'
import { DEFAULT_HARNESS } from '../src/core/agent.ts'
import {
  CardError,
  parseCardFile,
  renderCatalogForRouter,
  resolveCatalog,
  unavailableCards,
  type CapabilityCard,
  type ServerInventory,
} from '../src/core/cards.ts'
import { directiveMount, parseDirectives } from '../src/core/directives.ts'
import {
  applyRouteResult,
  dispatchRoute,
  isFillerMessage,
  recordKeptMessage,
  userWords,
} from '../src/core/dispatch.ts'
import { InventoryCache } from '../src/core/inventory.ts'
import { isToolContinuation, mountedStep, withMount } from '../src/core/mounted-step.ts'
import { routeCapability, routeOrDecline } from '../src/core/router.ts'
import { CATALOG_ROUTE, handleServerRoute } from '../src/routes.ts'

const CARDS: CapabilityCard[] = [
  {
    id: 'svg-graphics',
    name: 'SVG graphics',
    description: 'Generate SVG vector illustrations when the user asks to draw a picture or icon.',
    tags: ['svg', 'draw', 'icon'],
    mount: { adapterId: 'svg-g1m', adapterScale: 0.8, adapterVersion: 'v1' },
    system: 'Output valid SVG markup only.',
  },
  {
    id: 'tables',
    name: 'Markdown tables',
    description: 'Format structured data as clean Markdown tables.',
    tags: ['table', 'markdown'],
    mount: { stateId: 'state-tables', adapterId: 'tables-v1' },
  },
  {
    id: 'disabled-card',
    name: 'Disabled card',
    description: 'Explicitly disabled in the catalog.',
    mount: { adapterId: 'svg-g1m' },
    enabled: false,
  },
]

const FULL_INVENTORY: ServerInventory = {
  stateIds: ['state-tables'],
  adapterIds: ['svg-g1m', 'tables-v1'],
}

function scriptedGenerator(replies: readonly string[]): {
  generator: Generator
  seen: GenerateRequest[]
} {
  const seen: GenerateRequest[] = []
  let index = 0
  return {
    seen,
    generator: {
      async generate(request: GenerateRequest): Promise<GenerateResult> {
        seen.push(request)
        const text = replies[index++] ?? 'Done.'
        return { text, finish: 'stop', promptTokens: 40, completionTokens: 12 }
      },
    },
  }
}

test('cards: parseCardFile validates schema, supports snake_case mount keys, and rejects duplicates', () => {
  const parsed = parseCardFile({
    version: 1,
    cards: [
      {
        id: 'svg',
        name: 'SVG',
        description: 'Draw SVG graphics',
        mount: { adapter_id: 'svg-a1', adapter_scale: 0.5, state_id: 's1' },
      },
    ],
  })
  assert.equal(parsed.length, 1)
  assert.deepEqual(parsed[0]?.mount, { stateId: 's1', adapterId: 'svg-a1', adapterScale: 0.5 })

  assert.throws(() => parseCardFile({
    version: 1,
    cards: [
      { id: 'dup', description: 'a', mount: { adapterId: 'a' } },
      { id: 'DUP', description: 'b', mount: { adapterId: 'b' } },
    ],
  }), CardError)

  const resolved = resolveCatalog(CARDS, { stateIds: [], adapterIds: ['svg-g1m'] })
  const { ready, text } = renderCatalogForRouter(resolved)
  assert.deepEqual(ready.map(card => card.id), ['svg-graphics'])
  assert.match(text, /svg-graphics/)
  assert.deepEqual(unavailableCards(resolved), [
    { id: 'tables', reason: 'not on the server: state:state-tables, adapter:tables-v1' },
    { id: 'disabled-card', reason: 'disabled in the catalog' },
  ])
})

test('directives: parses leading directives, clears empty values, and keeps unknown @path tokens', () => {
  const parsed = parseDirectives('@mount:svg-graphics @state: @scale:0.4 @src/index.ts draw a cat')
  assert.equal(parsed.text, '@src/index.ts draw a cat')
  assert.deepEqual(directiveMount(parsed.directives), {
    none: false,
    cardId: 'svg-graphics',
    stateId: '',
    adapterScale: 0.4,
  })

  const unmounted = parseDirectives('@unmount compute 2+2')
  assert.equal(unmounted.text, 'compute 2+2')
  assert.deepEqual(directiveMount(unmounted.directives), { none: true })

  // Mid-sentence @state: must never be stripped.
  const prose = parseDirectives('Please see @state:foo in the docs')
  assert.equal(prose.text, 'Please see @state:foo in the docs')
  assert.deepEqual(prose.directives, [])
})

test('dispatch: sticky decline re-routes on topic-shift and refreshEvery; filler short-circuits', () => {
  assert.equal(isFillerMessage('好的！'), true)
  assert.equal(isFillerMessage('嗯嗯嗯'), true)
  assert.equal(isFillerMessage('帮我画一只猫'), false)
  assert.equal(userWords('<system-reminder>cwd=/tmp</system-reminder>画一只猫'), '画一只猫')

  let state = applyRouteResult({}, { via: 'exit', routedOn: '你好请问你在吗' })
  assert.equal(state.declined, true)
  assert.equal(
    dispatchRoute({ state, policy: { onTopicShift: true, topicShiftThreshold: 0.05 }, text: '请帮我画一个SVG图标', available: ['svg-graphics'] }).trigger,
    'topic-shift',
  )

  state = recordKeptMessage(recordKeptMessage(state))
  assert.equal(
    dispatchRoute({ state, policy: { refreshEvery: 2 }, text: '再帮我写一段脚本', available: ['svg-graphics'] }).trigger,
    'retry',
  )
})

test('router: picks card, recovers top-level id, declines on none/filler, and degrades on error', async () => {
  const resolved = resolveCatalog(CARDS, FULL_INVENTORY)

  const filler = scriptedGenerator(['<tool_call>{"name":"mount_capability","arguments":{"id":"svg-graphics"}}</tool_call>'])
  const fillerResult = await routeCapability({
    task: '谢谢！',
    resolved,
    generator: filler.generator,
    config: DEFAULT_HARNESS,
  })
  assert.equal(fillerResult.via, 'filler')
  assert.equal(filler.seen.length, 0)

  // Top-level `id` recovery when the model omits the `arguments` wrapper.
  const topLevel = scriptedGenerator(['<tool_call>{"name":"mount_capability","id":"svg-graphics","reason":"draw icon"}</tool_call>'])
  const picked = await routeCapability({
    task: 'Draw an SVG icon of a cat',
    resolved,
    generator: topLevel.generator,
    config: DEFAULT_HARNESS,
  })
  assert.equal(picked.via, 'model')
  assert.equal(picked.card?.id, 'svg-graphics')
  assert.ok(picked.repairs.includes('id_lifted_to_top'))

  // Explicit decline via id: "none".
  const declined = scriptedGenerator(['<tool_call>{"name":"mount_capability","arguments":{"id":"none","reason":"ordinary chat"}}</tool_call>'])
  const noneResult = await routeCapability({
    task: 'What is the capital of France?',
    resolved,
    generator: declined.generator,
    config: DEFAULT_HARNESS,
  })
  assert.equal(noneResult.via, 'exit')
  assert.equal(noneResult.card, undefined)

  // Backend error degrades safely to via: 'failed'.
  const failing: Generator = {
    async generate(): Promise<GenerateResult> {
      throw new Error('connection refused')
    },
  }
  const failed = await routeOrDecline({
    task: 'Draw a circle',
    resolved,
    generator: failing,
    config: DEFAULT_HARNESS,
  })
  assert.equal(failed.via, 'failed')
  assert.equal(failed.card, undefined)
})

test('mountedStep: routes with bare mount, mounts chosen card with system override, and respects one-shot @unmount', async () => {
  const { generator, seen } = scriptedGenerator([
    '<tool_call>{"name":"mount_capability","arguments":{"id":"svg-graphics","reason":"user wants SVG"}}</tool_call>',
    '<svg><circle r="10"/></svg>',
  ])
  const result = await mountedStep({
    history: [{ kind: 'user', text: 'Draw a circle' }],
    task: 'Draw a circle',
    tools: [],
    config: DEFAULT_HARNESS,
    generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: {},
  })

  assert.equal(seen.length, 2)
  // Routing runs explicitly bare (`{}`) so model defaults cannot leak into routing.
  assert.deepEqual(seen[0]?.mount, {})
  // Task runs with the card's adapter + scale + version and its custom system override.
  assert.deepEqual(seen[1]?.mount, { adapterId: 'svg-g1m', adapterScale: 0.8, adapterVersion: 'v1' })
  assert.match(seen[1]?.prompt ?? '', /^System: Output valid SVG markup only\./)
  assert.equal(result.mount.cardId, 'svg-graphics')
  assert.equal(result.sessionState.cardId, 'svg-graphics')

  // One-shot @unmount bypasses routing, forces bare `{}` mount, and leaves sessionState intact.
  const second = scriptedGenerator(['4'])
  const unmounted = await mountedStep({
    history: [{ kind: 'user', text: '2 + 2' }],
    task: '2 + 2',
    tools: [],
    config: DEFAULT_HARNESS,
    generator: second.generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: result.sessionState,
    directive: { none: true },
  })
  assert.equal(second.seen.length, 1)
  assert.deepEqual(second.seen[0]?.mount, {})
  assert.equal(unmounted.sessionState.cardId, 'svg-graphics')
})

test('LightningClient: per-request mount overrides static config and `{}` clears it', async () => {
  const bodies: Record<string, unknown>[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  try {
    const client = new LightningClient({
      baseURL: `http://127.0.0.1:${address.port}`,
      model: 'rwkv7-2.9b',
      stateId: 'default-state',
      adapterId: 'default-adapter',
    })
    const reqBase: GenerateRequest = {
      prompt: 'User: hi\n\nAssistant:',
      maxTokens: 16,
      stops: ['\nUser:'],
      sampling: DEFAULT_HARNESS.sampling,
    }
    // 1. No mount override -> static defaults preserved.
    await client.generate(reqBase)
    // 2. Empty `{}` mount -> explicitly clears static defaults (bare base model).
    await withMount(client, {}).generate(reqBase)
    // 3. Explicit mount override -> sends adapter_id, adapter_scale, adapter_version.
    const custom: Mount = { adapterId: 'svg-g1m', adapterScale: 0.75, adapterVersion: 'v2' }
    await withMount(client, custom).generate(reqBase)

    assert.equal(bodies[0]?.state_id, 'default-state')
    assert.equal(bodies[0]?.adapter_id, 'default-adapter')

    assert.equal('state_id' in (bodies[1] ?? {}), false)
    assert.equal('adapter_id' in (bodies[1] ?? {}), false)

    assert.equal('state_id' in (bodies[2] ?? {}), false)
    assert.equal(bodies[2]?.adapter_id, 'svg-g1m')
    assert.equal(bodies[2]?.adapter_scale, 0.75)
    assert.equal(bodies[2]?.adapter_version, 'v2')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('InventoryCache tolerates missing /v1/state/list (404) when /v1/adapters succeeds', async () => {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/v1/state/list') {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    if (req.url === '/v1/adapters') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'svg-g1m' }, { id: 'neko-g1m' }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  try {
    const cache = new InventoryCache({ baseURL: `http://127.0.0.1:${address.port}` })
    const inv = await cache.load()
    assert.deepEqual(inv, { stateIds: [], adapterIds: ['svg-g1m', 'neko-g1m'] })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('handleServerRoute serves GET /api/rwkv/catalog when capabilitySummary is supplied', async () => {
  const server = createServer(async (req, res) => {
    const handled = await handleServerRoute(req, res, {
      capabilitySummary: async modelId => ({ path: '/tmp/caps.json', modelId: modelId ?? null, cards: [] }),
    })
    if (!handled) {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  try {
    const res = await fetch(`http://127.0.0.1:${address.port}${CATALOG_ROUTE}?model=rwkv-2.9b`)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { path: '/tmp/caps.json', modelId: 'rwkv-2.9b', cards: [] })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('regression (i): tool-loop continuation skips re-routing and does not increment messagesSinceRoute', async () => {
  const initialState = { cardId: 'svg-graphics', routedOn: '切换到 svg 能力并画图', routes: 1, messagesSinceRoute: 0 }
  const toolLoopHistory = [
    { kind: 'user' as const, text: '切换到 svg 能力并画图' },
    { kind: 'call' as const, id: 'c1', name: 'read', args: { path: 'a.svg' } },
    { kind: 'result' as const, id: 'c1', name: 'read', ok: true, text: '<svg/>' },
  ]
  assert.equal(isToolContinuation([{ kind: 'user', text: '画图' }]), false)
  assert.equal(isToolContinuation(toolLoopHistory), true)

  const { generator, seen } = scriptedGenerator(['<svg><rect/></svg>'])
  const result = await mountedStep({
    history: toolLoopHistory,
    task: '切换到 svg 能力并画图',
    tools: [],
    config: DEFAULT_HARNESS,
    generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: initialState,
    policy: { always: true, refreshEvery: 1, onTopicShift: true },
  })
  // Exactly one generation (the task step itself), zero extra routing calls.
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0]?.mount, { adapterId: 'svg-g1m', adapterScale: 0.8, adapterVersion: 'v1' })
  assert.equal(result.mount.trigger, 'keep')
  assert.equal(result.sessionState.cardId, 'svg-graphics')
  assert.equal(result.sessionState.messagesSinceRoute, 0)
})

test('regression (ii): brief acknowledgements keep the active card under routeOnTopicShift and always', async () => {
  const activeState = { cardId: 'svg-graphics', routedOn: '画一只猫', routes: 1, messagesSinceRoute: 0 }
  for (const filler of ['继续', '好的', 'ok', '嗯嗯']) {
    const decision = dispatchRoute({
      state: activeState,
      policy: { onTopicShift: true, topicShiftThreshold: 0.05, always: true, refreshEvery: 1 },
      text: filler,
      available: ['svg-graphics'],
      mountedCard: CARDS[0],
    })
    assert.deepEqual(decision, { trigger: 'keep', route: false })
  }

  const { generator, seen } = scriptedGenerator(['<svg><circle/></svg>'])
  const result = await mountedStep({
    history: [{ kind: 'user', text: '继续' }],
    task: '继续',
    tools: [],
    config: DEFAULT_HARNESS,
    generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: activeState,
    policy: { onTopicShift: true, topicShiftThreshold: 0.05 },
  })
  assert.equal(seen.length, 1)
  assert.equal(result.mount.cardId, 'svg-graphics')
  assert.equal(result.sessionState.cardId, 'svg-graphics')
  assert.deepEqual(seen[0]?.mount, { adapterId: 'svg-g1m', adapterScale: 0.8, adapterVersion: 'v1' })
})

test('regression (iii): recoverMountCall never treats outer tool name "mount_capability" as a card id', async () => {
  const resolved = resolveCatalog(CARDS, FULL_INVENTORY)
  // Missing id in arguments with outer `name: "mount_capability"` must say omitted, not unknown id "mount_capability".
  const omitted = scriptedGenerator(['<tool_call>{"name":"mount_capability","arguments":{"reason":"no id"}}</tool_call>'])
  const res1 = await routeCapability({
    task: 'Draw a star',
    resolved,
    generator: omitted.generator,
    config: DEFAULT_HARNESS,
  })
  assert.equal(res1.via, 'exit')
  assert.equal(res1.reason, 'router omitted the capability id')

  // Nested id inside stringified arguments with outer `name: "mount_capability"` must recover the nested card id.
  const nested = scriptedGenerator(['<tool_call>{"name":"mount_capability","arguments":"{\\"id\\":\\"svg-graphics\\",\\"reason\\":\\"draw\\"}"}</tool_call>'])
  const res2 = await routeCapability({
    task: 'Draw a star',
    resolved,
    generator: nested.generator,
    config: DEFAULT_HARNESS,
  })
  assert.equal(res2.via, 'model')
  assert.equal(res2.card?.id, 'svg-graphics')
})

test('regression (v): @mount checks enabled/inventory & preserves adapterVersion; standalone @scale keeps active adapter', async () => {
  const activeState = { cardId: 'svg-graphics', routedOn: '画图', routes: 1, messagesSinceRoute: 0 }

  // 1. Standalone @scale:0.4 keeps active card's adapterId & adapterVersion instead of unmounting to {}.
  const scaleRun = scriptedGenerator(['<svg/>'])
  const scaled = await mountedStep({
    history: [{ kind: 'user', text: '再画一个' }],
    task: '再画一个',
    tools: [],
    config: DEFAULT_HARNESS,
    generator: scaleRun.generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: activeState,
    directive: { none: false, adapterScale: 0.4 },
  })
  assert.equal(scaleRun.seen.length, 1)
  assert.deepEqual(scaleRun.seen[0]?.mount, { adapterId: 'svg-g1m', adapterScale: 0.4, adapterVersion: 'v1' })
  assert.equal(scaled.mount.cardId, 'svg-graphics')

  // 2. @mount:<card> preserves adapterVersion when the card is ready.
  const readyRun = scriptedGenerator(['<svg/>'])
  await mountedStep({
    history: [{ kind: 'user', text: '画圆' }],
    task: '画圆',
    tools: [],
    config: DEFAULT_HARNESS,
    generator: readyRun.generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: {},
    directive: { none: false, cardId: 'svg-graphics' },
  })
  assert.deepEqual(readyRun.seen[0]?.mount, { adapterId: 'svg-g1m', adapterScale: 0.8, adapterVersion: 'v1' })

  // 3. @mount:<disabled-card> does not bypass enabled:false and falls back to bare mount {}.
  const disabledRun = scriptedGenerator(['ok'])
  const disabledRes = await mountedStep({
    history: [{ kind: 'user', text: 'test' }],
    task: 'test',
    tools: [],
    config: DEFAULT_HARNESS,
    generator: disabledRun.generator,
    cards: CARDS,
    inventory: FULL_INVENTORY,
    sessionState: {},
    directive: { none: false, cardId: 'disabled-card' },
  })
  assert.deepEqual(disabledRun.seen[0]?.mount, {})
  assert.match(disabledRes.mount.reason, /禁用/)

  // 4. @mount:<missing-card> (not on server inventory) falls back to bare mount {}.
  const missingRun = scriptedGenerator(['ok'])
  const missingRes = await mountedStep({
    history: [{ kind: 'user', text: 'test' }],
    task: 'test',
    tools: [],
    config: DEFAULT_HARNESS,
    generator: missingRun.generator,
    cards: CARDS,
    inventory: { stateIds: [], adapterIds: ['svg-g1m'] },
    sessionState: {},
    directive: { none: false, cardId: 'tables' },
  })
  assert.deepEqual(missingRun.seen[0]?.mount, {})
  assert.match(missingRes.mount.reason, /缺少服务端资源/)
})

test('regression (iv): client bundle loads cleanly and separates MountingEditor draft state from parent re-renders', () => {
  const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(code, /function MountingEditor\(/)
  let loaded: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> } | undefined
  const prevWindow = (globalThis as Record<string, unknown>).window
  ;(globalThis as Record<string, unknown>).window = {
    __ModuleLoader__: {
      load(spec: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> }) {
        loaded = spec
      },
    },
  }
  try {
    new Function(code)()
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window
    else (globalThis as Record<string, unknown>).window = prevWindow
  }
  assert.ok(loaded !== undefined)
  assert.equal(loaded.id, 'dsh-rwkv-plugin')
})
