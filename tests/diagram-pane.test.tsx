import type { ClientSurface, RenderSurface } from 'claude-code'
import { expect, test, type FoundElement } from 'claude-code/testing'

import { place } from '../hooks/diagram'
import { LOAD_MS } from '../hooks/frames'
import Motion from '../hooks/motion'
import { liveFileName } from '../hooks/publish'
import type { LiveMessage, LiveStatus, PlanStep, Touch } from '../types'
import { APP, BRIEF, GROUP, LIVE, PROJECT, RECORDS, REGISTRY, SUB, T0, prompt, record, row, starts, status, world, type Engine, type On } from './world'

const OPEN_TOOL = 'mcp__ccd_window__open_session_in'
const PANE = {
  plugin: 'master-session',
  component: 'Pane',
  requestId: 'sub-sessions',
  props: {
    title: 'Sub-sessions',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const appOf = (id: string) => `local_app-${id}`
const steps = (...done: PlanStep['status'][]): PlanStep[] =>
  done.map((status, index) => ({ content: `Step ${index + 1}`, status }))
const file = (path: string): Touch => ({ path, action: 'edit', at: T0 })
const sent = (at: number, to: string): LiveMessage => ({ id: `sent-${at}`, direction: 'sent', peer: to, at })

/** A sub-session that this session, the master, started. */
const sub = (id: string, over: Partial<LiveStatus> = {}): LiveStatus =>
  status({ id, appId: appOf(id), groups: [APP], startedIn: APP, title: id, at: T0, ...over })

const API = sub('billing-api', {
  state: 'working',
  cwd: 'D:/work/billing-api',
  steps: steps('completed', 'completed', 'in_progress', 'pending', 'pending'),
  finished: ['Set up the branch'],
  files: [file('src/invoices/total.ts'), file('test/total.test.ts')],
  agents: [{ id: 'a1', title: 'Benchmark design B', status: 'running', done: 3, total: 5 }],
  context: { tokens: 118_000, window: 200_000, percent: 59 },
})
const SIX = [
  API,
  sub('search', { state: 'working' }),
  sub('auth-service', { state: 'waiting', why: 'approval' }),
  sub('infra'),
  sub('mobile-app'),
  sub('web-app'),
]

/** This session is a registered master in the desktop app, its pane open once it started. */
function masterWorld(on: On, others: LiveStatus[] = SIX, surfaces: RenderSurface[] = ['desktop']) {
  const opened: Record<string, unknown>[] = []
  // Before the world's own, which answer every tool and hold the store.
  on('tool.call', { tool: OPEN_TOOL }, async (_, e) => {
    const { session_id, target } = e as unknown as Record<string, unknown>
    opened.push({ session_id, target })
    return (await app.answer()) as never
  })
  const at = world(on, {
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
  on('session.surfaces', () => {
    if (app.isFailing) throw new Error('not known')
    return { value: surfaces }
  })
  const app = {
    /** Asked for its surfaces, the app fails. */
    isFailing: false,
    opened,
    surfaces,
    /** What the app answers to Open session. */
    answer: async (): Promise<unknown> => ({ result: {}, text: 'Shown.' }),
    publish: (one: LiveStatus) => at.put(`${LIVE}/${liveFileName(one)}`, JSON.stringify(one)),
    /** The app's own record: its title goes before the one in the status file. */
    list: (one: LiveStatus, over: { title?: string; isArchived?: boolean } = {}) =>
      at.put(
        `${RECORDS}/${one.appId}.json`,
        JSON.stringify({ ...(JSON.parse(record([one.id], one.title)) as object), ...over }),
      ),
  }
  for (const one of others) app.publish(one)

  return Object.assign(at, { app })
}
type At = ReturnType<typeof masterWorld>

const start = ($: Engine) => $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
const mount = ($: Engine) => $.ui.mount({ ...PANE, surface: 'desktop' })
type Ui = Awaited<ReturnType<typeof mount>>

/** Starts the session and mounts its pane, with the group read. */
async function shown($: Engine, at: At): Promise<Ui> {
  await start($)
  await at.clock.advance(1_000)
  return mount($)
}

const textsOf = async (ui: Pick<Ui, 'findAll'>) => (await ui.findAll({ type: 'Text' })).map(one => one.text)
const isSaid = async (ui: Pick<Ui, 'findAll'>, text: string) => (await textsOf(ui)).includes(text)
type Drawn = { source: string; alt: string; width?: number; height?: number }
/** The drawings in the pane: the one on show, and while it loads the one that follows. */
const drawingsOf = async (ui: Ui) =>
  (await ui.findAll({ type: 'Svg' })).filter(one => one.props.isInteractive).map(one => one.props as Drawn)
const svgOf = async (ui: Ui): Promise<Drawn | undefined> => (await drawingsOf(ui))[0]
const nodesOf = async (ui: Ui) =>
  (await ui.findAll({ type: 'Button' })).filter(one => one.key?.startsWith('node:'))
const dotsOf = async (ui: Ui) => ((await svgOf(ui))?.source.match(/class="dot"/g) ?? []).length
const show = (at: At, isShown: boolean) => {
  at.panes = at.panes.map(pane => ({ ...pane, isShown }))
}
/** Which surfaces the session draws on from now on. */
const attach = (at: At, ...surfaces: RenderSurface[]) => void at.app.surfaces.splice(0, Infinity, ...surfaces)
/** The person goes to another session, and comes back to this one. */
const leave = (at: At) => {
  attach(at)
  show(at, false)
}
const comeBack = (at: At, surface: RenderSurface = 'desktop') => {
  attach(at, surface)
  show(at, true)
}
const setMaster = ($: Engine, args: '' | 'off') =>
  $.command.run({ command: 'master-session:master-session', args } as Parameters<typeof $.command.run>[0])
const subs = ($: Engine) => $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
/** This session runs /clear; the app and the disk know nothing of its new conversation yet. */
async function clear($: Engine, at: At) {
  at.session.id = 'conversation-2'
  await $.classic.SessionStart({ source: 'clear' })
  await at.clock.advance(1_000)
}
/** What the followers do in a minute: looks at the panes, reads for the diagram, reads for the list. */
async function minuteOf(at: At) {
  at.paneChecks = 0
  at.fsCalls.length = 0
  await at.clock.advance(60_000)
  return { looks: at.paneChecks, liveReads: at.fsCalls.filter(one => one === `list ${LIVE}`).length }
}
const NO_OPEN = (name: string) => `Couldn't open it from here. Pick "${name}" in the sidebar.`

test('the group shows as a diagram, in words too, with a count and the motion switch', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)

  const alt = String((await svgOf(ui))?.alt)
  expect(alt).toContain('Master platform, this session: ')
  expect(alt).toContain('billing-api: Working, 2 of 5 steps done.')
  expect(alt).toContain('auth-service: Needs your OK.')
  expect(await isSaid(ui, '2 working, 1 waiting, 3 idle')).toBe(true)
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: on')
  await ui.unmount()
})

test('each node has a button over it, named, that reaches its right and bottom edge', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)

  const parent = (await ui.findAll({ type: 'Box' })).find(
    one => (one.children[0] as FoundElement | undefined)?.type === 'Svg',
  )
  // After the picture that gives the size, and the drawing.
  const [, , ...spots] = (parent?.children ?? []) as FoundElement[]
  const viewBox = /viewBox="0 0 (\d+) (\d+)"/.exec((await svgOf(ui))?.source ?? '')
  const [width, height] = [Number(viewBox?.[1]), Number(viewBox?.[2])]
  const { center, nodes } = place(SIX.map(one => one.id), width)
  const places = [{ ...center, id: 'conversation-1' }, ...nodes].sort((a, b) => b.x + b.y - (a.x + a.y))

  expect(spots.map(one => (one.children[0] as FoundElement).props.key)).toEqual(places.map(one => `node:${one.id}`))
  spots.forEach((spot, index) => {
    const { x, y, r } = places[index]!
    expect(spot.props).toMatchObject({
      position: 'absolute',
      top: 0,
      left: 0,
      width: `${Math.round(((x + r) / width) * 100)}%`,
      height: `${Math.round(((y + r) / height) * 100)}%`,
      justifyContent: 'flex-end',
      alignItems: 'flex-end',
    })
  })
  expect((await ui.find({ key: 'node:auth-service' }))?.props).toMatchObject({
    label: 'auth-service: Needs your OK',
    plain: true,
  })
  await ui.unmount()
})

test('the drawing grows with the pane, and each button is as big as its circle', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  const seen = async (bodyColumns: number, bodyRows: number) => {
    await ui.redraw({ ...PANE.props, bodyColumns, scroll: { offset: 0, bodyRows } })
    const drawing = await svgOf(ui)
    const size = /viewBox="0 0 (\d+) \d+" width="(\d+)" height="(\d+)"/.exec(drawing?.source ?? '')
    const [units, width, height] = [Number(size?.[1]), Number(size?.[2]), Number(size?.[3])]
    // The app gives an animated drawing without a height 150 pixels, whatever its shape.
    expect([drawing?.width, drawing?.height]).toEqual([width, height])
    const zoom = width / units
    for (const [key, r] of [['node:auth-service', 20], ['node:conversation-1', 31]] as const) {
      const cover = ((await ui.find({ key }))?.children[0] as FoundElement).props as { width: number; height: number }
      expect(Math.abs(cover.width - 2 * r * zoom)).toBeLessThan(1)
      expect(cover.height).toBe(cover.width)
    }

    return width
  }
  expect(await seen(78, 46)).toBeGreaterThan(540)
  expect(await seen(46, 46)).toBeLessThanOrEqual(322)
  // Narrower than the smallest drawing, it is made smaller as a whole.
  expect(await seen(36, 46)).toBeLessThanOrEqual(252)
  await ui.unmount()
})

test('a changed drawing loads behind the one on show, and only then takes its place', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  const [first, ...none] = await drawingsOf(ui)
  expect(none).toEqual([])

  at.app.publish({ ...API, steps: steps('completed', 'completed', 'completed', 'pending', 'pending') })
  await at.clock.advance(500)
  const [still, next, ...more] = await drawingsOf(ui)
  // Were anything of it to change, the app would load it anew too.
  expect(still).toEqual(first)
  expect(next?.source).toContain('3/5')
  expect(more).toEqual([])

  // A further change waits its turn.
  at.app.publish({ ...API, steps: steps('completed', 'completed', 'completed', 'completed', 'pending') })
  await at.clock.advance(LOAD_MS)
  expect((await drawingsOf(ui))[0]).toEqual(next)
  await at.clock.advance(500 + LOAD_MS)
  const last = await drawingsOf(ui)
  expect(last).toHaveLength(1)
  expect(last[0]?.source).toContain('4/5')
  await ui.unmount()
})

test('the drawing that loads is out of sight, and the one on show covers its place', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  at.app.publish({ ...API, state: 'idle' })
  await at.clock.advance(500)
  const holds = (await ui.findAll({ type: 'Box' })).filter(one => {
    const [child] = one.children as FoundElement[]
    return child?.type === 'Svg' && child.props.isInteractive
  })
  expect(holds.map(one => one.props)).toEqual([
    expect.objectContaining({ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', overflow: 'hidden' }),
    expect.objectContaining({ position: 'absolute', top: 0, left: 0, width: '100%', height: 0.1, overflow: 'hidden' }),
  ])
  await ui.unmount()
})

test('nothing is drawn over a circle to hold its button', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  for (const { key } of await nodesOf(ui)) {
    const [cover, ...rest] = ((await ui.find({ key: `${key}` }))?.children ?? []) as FoundElement[]
    expect(rest).toEqual([])
    expect(cover?.type).toBe('Svg')
    expect(cover?.props.source).toMatch(/^<svg [^>]*><\/svg>$/)
  }
  await ui.unmount()
})

test('a node keeps its button after a /clear, of a sub-session and of this session', async ($, on) => {
  const solo = sub('solo')
  const at = masterWorld(on, [solo])
  const ui = await shown($, at)
  const keys = async () => (await nodesOf(ui)).map(one => one.key).sort()
  expect(await keys()).toEqual(['node:conversation-1', 'node:solo'])
  const source = (await svgOf(ui))?.source

  at.app.publish({ ...solo, id: 'solo-2' })
  await at.clock.advance(1_000)
  expect(await keys()).toEqual(['node:conversation-1', 'node:solo-2'])
  // It looks the same, so it is not drawn anew.
  expect((await svgOf(ui))?.source).toBe(source)

  await clear($, at)
  expect(await keys()).toEqual(['node:conversation-2', 'node:solo-2'])
  await ui.press({ key: 'node:solo-2' })
  expect(await isSaid(ui, 'solo')).toBe(true)
  await ui.unmount()
})

test('without a master there is no button in the middle', async ($, on) => {
  const at = world(on, { files: { ...SUB, [`${RECORDS}/${GROUP}.json`]: JSON.stringify({ cliSessionId: 'master-conversation', title: 'platform', isArchived: true }) } })
  on('session.surfaces', () => ({ value: ['desktop'] }))
  await start($)
  await at.clock.advance(1_000)
  const ui = await mount($)

  expect((await svgOf(ui))?.alt).toContain('No master.')
  expect((await nodesOf(ui)).map(one => one.key)).toEqual(['node:conversation-1'])
  await ui.unmount()
})

test("a node opens its session's details, and back returns", async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.press({ key: 'node:billing-api' })

  expect(await ui.find({ type: 'Svg' })).toBe(undefined)
  const texts = await textsOf(ui)
  // The bar carries its own heading: "Context" and the figures are one text.
  const context = 'Context 59% full, 118k of 200k tokens'
  const order = ['billing-api', 'Working', 'D:/work/billing-api', 'Tasks', 'Files', 'Subagents', context]
  expect(texts.filter(one => order.includes(one))).toEqual(order)
  for (const text of [
    '2 of 5 done',
    '✓ Step 1',
    '▸ Step 3',
    '○ Step 4',
    'Done earlier: Set up the branch',
    'in src/invoices, test',
    'edit src/invoices/total.ts',
    'Benchmark design B',
    'Working, 3/5',
  ]) expect(texts).toContain(text)

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await ui.find({ key: 'back' })).toBe(undefined)
  await ui.unmount()
})

test('empty parts of the details say so', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.press({ key: 'node:infra' })

  const texts = await textsOf(ui)
  for (const text of ['No task list yet', 'None touched yet', 'None running', 'Not measured yet']) {
    expect(texts).toContain(text)
  }
  await ui.unmount()
})

test('the details of the master, this session, open too and offer no way to open it', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.press({ key: 'node:conversation-1' })
  expect(await isSaid(ui, 'platform')).toBe(true)
  expect(await ui.find({ key: 'open-session' })).toBe(undefined)
  await ui.unmount()
})

test('details follow a rename, new steps and a /clear, and no other session of that name', async ($, on) => {
  const namesake = sub('other', { title: 'billing-api', cwd: 'D:/work/other' })
  const at = masterWorld(on, [API, namesake])
  const ui = await shown($, at)
  await ui.press({ key: 'node:billing-api' })

  at.app.publish({ ...API, title: 'invoices', steps: steps('completed', 'completed', 'completed') })
  await at.clock.advance(500)
  expect(await isSaid(ui, 'invoices')).toBe(true)
  expect(await isSaid(ui, '3 of 3 done')).toBe(true)

  at.app.publish({ ...API, id: 'after-clear', title: 'invoices', steps: [], cwd: 'D:/work/cleared' })
  await at.clock.advance(500)
  expect(await isSaid(ui, 'D:/work/cleared')).toBe(true)
  expect(await isSaid(ui, 'No task list yet')).toBe(true)
  await ui.unmount()
})

test('details of a session whose app id comes later follow it too', async ($, on) => {
  const early = sub('early', { appId: '' })
  const at = masterWorld(on, [early])
  const ui = await shown($, at)
  await ui.press({ key: 'node:early' })
  expect(await ui.find({ key: 'open-session' })).toBe(undefined)

  at.disk.delete(`${LIVE}/${liveFileName(early)}`)
  at.app.publish({ ...early, appId: appOf('early') })
  await at.clock.advance(500)
  expect(await ui.find({ key: 'open-session' })).toBeDefined()
  at.app.publish({ ...early, id: 'after-clear', appId: appOf('early'), cwd: 'D:/work/cleared' })
  await at.clock.advance(500)
  expect(await isSaid(ui, 'D:/work/cleared')).toBe(true)
  await ui.unmount()
})

test('when the session is archived the pane goes back to the diagram, and stays there', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.press({ key: 'node:billing-api' })

  at.app.list(API, { isArchived: true })
  await at.clock.advance(31_000)
  expect(await ui.find({ key: 'back' })).toBe(undefined)
  expect((await svgOf(ui))?.alt).not.toContain('billing-api')

  at.app.list(API)
  await at.clock.advance(31_000)
  expect((await svgOf(ui))?.alt).toContain('billing-api')
  expect(await ui.find({ key: 'back' })).toBe(undefined)
  await ui.unmount()
})

test('the motion button saves the setting and stills the pulse', async ($, on) => {
  const saved: unknown[] = []
  on('store.set', { key: 'motion' }, (_, e, next) => {
    saved.push(e.value)
    return next(e)
  })
  const at = masterWorld(on)
  const ui = await shown($, at)
  const isPulsing = async () => (await svgOf(ui))?.source.includes('class="pulse"')
  expect(await isPulsing()).toBe(true)

  await ui.press({ key: 'motion' })
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: off')
  await at.clock.advance(LOAD_MS)
  expect(await isPulsing()).toBe(false)
  expect(saved).toEqual([false])

  await at.clock.advance(10_000)
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: off')
  await ui.press({ key: 'motion' })
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: on')
  await ui.unmount()
})

test('a setting that cannot be saved goes back to what it was', async ($, on) => {
  const toasts: unknown[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e)
    return { value: undefined } as never
  })
  on('store.set', { key: 'motion' }, () => ({ deny: 'locked' }))
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.press({ key: 'motion' })
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: on')
  expect(toasts).toHaveLength(1)
  await ui.unmount()
})

test("another session's motion setting arrives while the pane is shown", async ($, on) => {
  let isOn = true
  on('store.get', { key: 'motion' }, () => ({ value: isOn }))
  const at = masterWorld(on)
  const ui = await shown($, at)
  isOn = false
  await at.clock.advance(6_000)
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: off')
  await ui.unmount()
})

test('less motion in the system wins over the switch', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.setMotionReduced(true)
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: off (system setting)')
  await at.clock.advance(LOAD_MS)
  expect((await svgOf(ui))?.source).not.toContain('class="pulse"')
  await ui.press({ key: 'motion' })
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: off (system setting)')

  await ui.setMotionReduced(false)
  expect((await ui.find({ key: 'motion' }))?.text).toBe('Motion: on')
  await ui.unmount()
})

test('the system setting is told once, and again only when it changes', () => {
  const posts: unknown[] = []
  const surface = {
    elements: { Box: () => ({}) },
    state: undefined as boolean | undefined,
    isMotionReduced: false,
    setState: (next: boolean) => void (surface.state = next),
    post: (data: unknown) => void posts.push(data),
  }
  const call = () => Motion(undefined, surface as unknown as ClientSurface<boolean>)
  call()
  call()
  surface.isMotionReduced = true
  call()
  call()
  expect(posts).toEqual([false, true])
})

test('open session asks the app to focus a session this one started, and to split for others', async ($, on) => {
  const at = masterWorld(on, [
    API,
    sub('sibling', { startedIn: null }),
    // Its brief is not known: this session's start_session calls name it.
    sub('named', { startedIn: undefined, title: 'billing-ui' }),
    sub('unnamed', { startedIn: undefined }),
  ])
  at.put(
    `${PROJECT}/conversation-1.jsonl`,
    `${prompt('Coordinate')}${JSON.stringify({ type: 'assistant', timestamp: '2026-12-05T11:00:00Z', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'mcp__ccd_session__start_session', input: { title: 'billing-ui', prompt: 'go' } }] } })}\n`,
  )
  const ui = await shown($, at)
  for (const id of ['billing-api', 'sibling', 'named', 'unnamed']) {
    await ui.press({ key: `node:${id}` })
    await ui.press({ key: 'open-session' })
    expect(await ui.find({ type: 'Text', text: /Couldn't open/ })).toBe(undefined)
    await ui.press({ key: 'back' })
  }

  expect(at.app.opened).toEqual([
    { session_id: appOf('billing-api'), target: 'focus' },
    { session_id: appOf('sibling'), target: 'split' },
    { session_id: appOf('named'), target: 'focus' },
    { session_id: appOf('unnamed'), target: 'split' },
  ])
  await ui.unmount()
})

test('an app id of another form than the app gives is not handed to it', async ($, on) => {
  const odd = ['local_', 'local_a b', 'web', 'local_x\n'].map((appId, index) => sub(`odd-${index}`, { appId }))
  const at = masterWorld(on, [API, ...odd])
  const ui = await shown($, at)
  for (const { id } of odd) {
    await ui.press({ key: `node:${id}` })
    expect(await isSaid(ui, id)).toBe(true)
    expect(await ui.find({ key: 'open-session' })).toBe(undefined)
    await ui.press({ key: 'back' })
  }
  await ui.press({ key: 'node:billing-api' })
  expect(await ui.find({ key: 'open-session' })).toBeDefined()
  await ui.unmount()
})

const FAILURES: [string, () => Promise<unknown>][] = [
  ['a refusal', async () => ({ deny: 'No' })],
  ['an error', async () => ({ result: 'Not on screen', isError: true })],
  [
    'a missing tool',
    async () => {
      throw new Error('No such tool')
    },
  ],
]
for (const [what, answer] of FAILURES) {
  test(`${what} from the app is said in one line, until the next try`, async ($, on) => {
    const at = masterWorld(on)
    const shows = at.app.answer
    at.app.answer = answer
    const ui = await shown($, at)
    await ui.press({ key: 'node:billing-api' })
    await ui.press({ key: 'open-session' })
    expect(await isSaid(ui, NO_OPEN('billing-api'))).toBe(true)

    // It is about that session only.
    await ui.press({ key: 'back' })
    await ui.press({ key: 'node:infra' })
    expect(await ui.find({ type: 'Text', text: /Couldn't open/ })).toBe(undefined)
    await ui.press({ key: 'back' })
    await ui.press({ key: 'node:billing-api' })
    at.app.answer = shows
    await ui.press({ key: 'open-session' })
    expect(await ui.find({ type: 'Text', text: /Couldn't open/ })).toBe(undefined)
    await ui.unmount()
  })
}

test('no answer from the app counts as a refusal after a while, and a late one takes it back', async ($, on) => {
  const at = masterWorld(on)
  at.app.answer = async () => {
    await at.clock.sleep(45_000)
    return { result: {} }
  }
  const ui = await shown($, at)
  await ui.press({ key: 'node:billing-api' })
  const press = ui.press({ key: 'open-session' })
  await at.clock.advance(20_000)
  expect(await isSaid(ui, NO_OPEN('billing-api'))).toBe(false)
  await at.clock.advance(11_000)
  expect(await isSaid(ui, NO_OPEN('billing-api'))).toBe(true)
  await at.clock.advance(20_000)
  await press
  expect(await isSaid(ui, NO_OPEN('billing-api'))).toBe(false)
  await ui.unmount()
})

test('before the first read has ended, the pane says so', async ($, on) => {
  const at = masterWorld(on)
  // Behind another tab nothing is read, so there is no group yet.
  at.isOpenedShown = false
  const ui = await shown($, at)
  expect(await textsOf(ui)).toEqual(['Reading the group…'])

  at.panes = at.panes.map(pane => ({ ...pane, isShown: true }))
  await at.clock.advance(1_000)
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  await ui.unmount()
})

test('the drawing is made anew only for a change that shows', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  const first = (await svgOf(ui))?.source

  await at.clock.advance(5_300)
  await ui.redraw({ ...PANE.props, isFocused: true })
  expect((await svgOf(ui))?.source).toBe(first)

  // Not part of the diagram.
  at.app.publish({ ...API, files: [file('src/new.ts')], context: null })
  await at.clock.advance(1_000)
  expect((await svgOf(ui))?.source).toBe(first)

  at.app.publish({ ...API, steps: steps('completed', 'completed', 'completed', 'pending', 'pending') })
  await at.clock.advance(1_000)
  expect((await svgOf(ui))?.source).not.toBe(first)
  await ui.unmount()
})

test('a run of dots is drawn, and once the last is over one drawing without them', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  const messages = [sent(at.clock.now(), appOf('infra'))]
  at.app.publish({ ...API, messages })
  await at.clock.advance(500 + LOAD_MS)
  expect(await dotsOf(ui)).toBe(1)

  messages.push(sent(at.clock.now(), appOf('web-app')))
  at.app.publish({ ...API, messages })
  await at.clock.advance(200 + LOAD_MS)
  const both = (await svgOf(ui))?.source
  expect(await dotsOf(ui)).toBe(2)
  // The first is over: no drawing for it alone.
  await at.clock.advance(900)
  await ui.redraw({ ...PANE.props, isFocused: true })
  expect((await svgOf(ui))?.source).toBe(both)

  await at.clock.advance(1_000 + LOAD_MS)
  const after = (await svgOf(ui))?.source
  expect(await dotsOf(ui)).toBe(0)
  expect(after).toContain('class="pulse"')
  await at.clock.advance(60_000)
  await ui.redraw({ ...PANE.props, isFocused: false })
  expect((await svgOf(ui))?.source).toBe(after)
  await ui.unmount()
})

test('a dot does not run again after the details', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  at.app.publish({ ...API, messages: [sent(at.clock.now(), appOf('infra'))] })
  await at.clock.advance(500)
  await ui.press({ key: 'node:infra' })
  await at.clock.advance(5_000)
  await ui.press({ key: 'back' })
  expect(await dotsOf(ui)).toBe(0)
  await ui.unmount()
})

for (const isAskedAnew of [true, false]) {
  const how = isAskedAnew ? 'by its first drawing' : 'by the next look, where the app asks for no drawing'
  test(`a dot from before the pane was hidden is gone when it is shown again, ${how}`, async ($, on) => {
    const at = masterWorld(on)
    let ui = await shown($, at)
    at.app.publish({ ...API, messages: [sent(at.clock.now(), appOf('infra'))] })
    await at.clock.advance(500 + LOAD_MS)
    const gliding = (await svgOf(ui))?.source
    expect(await dotsOf(ui)).toBe(1)

    show(at, false)
    await at.clock.advance(isAskedAnew ? 30 * 60_000 : 20_000)
    // Nothing is done for a pane that nobody sees.
    expect((await svgOf(ui))?.source).toBe(gliding)

    if (isAskedAnew) {
      await ui.unmount()
      ui = await mount($)
    } else {
      show(at, true)
      await at.clock.advance(500)
    }
    expect(await dotsOf(ui)).toBe(0)
    await ui.unmount()
  })
}

test('one watcher follows the group, and none once the pane is closed', async ($, on) => {
  const at = masterWorld(on)
  await start($)
  await at.clock.advance(1_000)
  await $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
  await at.clock.advance(1_000)
  at.paneChecks = 0
  at.fsCalls.length = 0
  await at.clock.advance(60_000)
  expect(at.paneChecks).toBe(120)
  expect(at.fsCalls.filter(one => one === `list ${LIVE}`)).toHaveLength(120)
  // The records, every 30 s, and no list of its own beside them.
  expect(at.fsCalls.filter(one => one === 'list C:/cfg/projects')).toHaveLength(2)

  at.panes = []
  await at.clock.advance(1_000)
  at.paneChecks = 0
  at.fsCalls.length = 0
  await at.clock.advance(20_000)
  expect(at.paneChecks).toBe(0)
  expect(at.fsCalls.filter(one => one === `list ${LIVE}`)).toEqual([])

  await $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
  await at.clock.advance(1_000)
  const ui = await mount($)
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  await ui.unmount()
})

test('a session that leaves its group gets the list back, and its group is no longer followed', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await $.command.run({ command: 'master-session:master-session', args: 'off' } as Parameters<typeof $.command.run>[0])
  await at.clock.advance(1_000)
  expect(await ui.find({ type: 'Svg' })).toBe(undefined)
  expect(await ui.find({ type: 'Text', text: /^Active in the last 30 minutes/ })).toBeDefined()
  at.paneChecks = 0
  at.fsCalls.length = 0
  await at.clock.advance(10_000)
  expect(at.paneChecks).toBe(20)
  expect(at.fsCalls.filter(one => one === `list ${LIVE}`)).toEqual([])
  await ui.unmount()
})

for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
  test(`${surface} keeps the list in a group`, async ($, on) => {
    const at = masterWorld(on, SIX, [surface])
    await start($)
    await at.clock.advance(1_000)
    at.fsCalls.length = 0
    await at.clock.advance(10_000)
    expect(at.fsCalls.filter(one => one === `list ${LIVE}`)).toEqual([])
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /^Sub-sessions · / })).toBeDefined()
    expect(await ui.find({ key: 'motion' })).toBe(undefined)
    await ui.unmount()
  })
}

test('/subs right after a /clear keeps the diagram and its one follower', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await clear($, at)
  await subs($)
  await at.clock.advance(1_000)
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })
  await ui.unmount()
})

test('/subs right after a /clear keeps the list of the group in a terminal', async ($, on) => {
  const at = masterWorld(on, SIX, ['terminal'])
  await start($)
  await at.clock.advance(1_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const heading = async () => (await ui.find({ type: 'Text', text: /^Sub-sessions · / }))?.text
  const before = await heading()
  expect(before).toBeDefined()
  await clear($, at)
  await subs($)
  await at.clock.advance(1_000)
  expect(await heading()).toBe(before)
  await ui.unmount()
})

test('the diagram and the list are each followed while a surface draws them', async ($, on) => {
  const at = masterWorld(on)
  at.put(`${PROJECT}/conversation-1.jsonl`, prompt('Coordinate') + starts(APP))
  const ui = await shown($, at)
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })

  // The desktop app leaves, a terminal stays: its list goes on.
  attach(at, 'terminal')
  await at.clock.advance(1_000)
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 0 })
  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await terminal.find({ type: 'Text', text: /late-sub/ })).toBe(undefined)
  at.put(`${PROJECT}/late.jsonl`, `${BRIEF.replaceAll(GROUP, APP)}${row({ type: 'custom-title', customTitle: 'late-sub' })}`)
  await at.clock.advance(31_000)
  expect(await terminal.find({ type: 'Text', text: /late-sub/ })).toBeDefined()
  await subs($)
  await at.clock.advance(1_000)
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 0 })

  // Both are attached: both are followed.
  attach(at, 'terminal', 'desktop')
  await at.clock.advance(1_000)
  expect(await minuteOf(at)).toEqual({ looks: 240, liveReads: 120 })
  expect(await ui.find({ type: 'Svg' })).toBeDefined()

  attach(at, 'desktop')
  await at.clock.advance(1_000)
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })
  await terminal.unmount()
  await ui.unmount()
})

test('a hidden pane has one follower too, which reads nothing', async ($, on) => {
  const at = masterWorld(on)
  at.isOpenedShown = false
  await start($)
  await at.clock.advance(1_000)
  await subs($)
  await subs($)
  await at.clock.advance(1_000)
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 0 })
  expect(at.fsCalls).toEqual([])
})

test('closing the pane goes back to the diagram; hiding it or a reload keeps the details', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  await ui.press({ key: 'node:billing-api' })
  show(at, false)
  await at.clock.advance(5_000)
  show(at, true)
  await at.clock.advance(1_000)
  expect(await ui.find({ key: 'back' })).toBeDefined()
  // What a reload runs.
  await start($)
  await at.clock.advance(1_000)
  expect(await ui.find({ key: 'back' })).toBeDefined()
  await ui.unmount()

  at.panes = []
  await at.clock.advance(1_000)
  await subs($)
  await at.clock.advance(1_000)
  const again = await mount($)
  expect(await again.find({ key: 'back' })).toBe(undefined)
  expect(await again.find({ type: 'Svg' })).toBeDefined()
  await again.unmount()
})

test('a long path loses its start, never its file name', async ($, on) => {
  const deep = 'packages/billing/src/modules/invoices/documents/templates/printable/invoice-total.test.ts'
  const name = `${'long-name-'.repeat(12)}end.ts`
  const at = masterWorld(on, [sub('billing-api', { files: [file('src/total.ts'), file(deep), file(name)] })])
  const ui = await shown($, at)
  await ui.press({ key: 'node:billing-api' })
  await ui.redraw({ ...PANE.props, bodyColumns: 44 })
  const rows = (await textsOf(ui)).filter(one => one.startsWith('edit '))
  expect(rows).toHaveLength(3)
  expect(rows[0]).toBe('edit src/total.ts')
  expect(rows[1]).toMatch(/^edit …\/(.+\/)?invoice-total\.test\.ts$/)
  expect(rows[2]).toMatch(/^edit ….*end\.ts$/)
  for (const one of rows) expect(one.length).toBeLessThanOrEqual(44)
  await ui.unmount()
})

for (const isOpen of [false, true]) {
  test(`coming back to the session is like coming back to the tab, with ${isOpen ? 'details' : 'the diagram'} open`, async ($, on) => {
    const at = masterWorld(on)
    const ui = await shown($, at)
    if (isOpen) await ui.press({ key: 'node:billing-api' })
    const before = JSON.stringify(await ui.drawn())
    const isSame = async () => JSON.stringify(await ui.drawn()) === before

    const calls: string[][] = []
    for (const [away, back] of [[() => show(at, false), () => show(at, true)], [() => leave(at), () => comeBack(at)]] as const) {
      away()
      await at.clock.advance(5_000)
      expect(await isSame()).toBe(true)
      at.fsCalls.length = 0
      back()
      expect(await isSame()).toBe(true)
      await at.clock.advance(1_000)
      expect(await isSame()).toBe(true)
      calls.push([...at.fsCalls])
    }
    expect(calls[0]?.length).toBeGreaterThan(0)
    expect(calls[1]).toEqual(calls[0])
    await ui.unmount()
  })
}

test('a message does not fly twice when the person leaves the session and comes back', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  at.app.publish({ ...API, messages: [sent(at.clock.now(), appOf('infra'))] })
  await at.clock.advance(500 + LOAD_MS)
  expect(await dotsOf(ui)).toBe(1)
  leave(at)
  await at.clock.advance(3_000)
  comeBack(at)
  for (let looks = 0; looks < 3; looks += 1) {
    await at.clock.advance(500)
    expect(await ui.find({ type: 'Svg' })).toBeDefined()
    expect(await dotsOf(ui)).toBe(0)
  }
  await ui.unmount()
})

test('a session that comes back on another surface gets the follower of what that draws', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  leave(at)
  await at.clock.advance(5_000)
  comeBack(at, 'terminal')
  await at.clock.advance(1_000)
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 0 })
  expect(at.fsCalls.filter(one => one === 'list C:/cfg/projects')).toHaveLength(2)

  leave(at)
  await at.clock.advance(5_000)
  comeBack(at)
  await at.clock.advance(1_000)
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })
  await ui.unmount()
})

test('a group that is left and joined again while the session is off screen is right on return', async ($, on) => {
  on('command.run', () => ({ text: '' }))
  const at = masterWorld(on)
  const ui = await shown($, at)
  leave(at)
  await setMaster($, 'off')
  await at.clock.advance(5_000)
  comeBack(at)
  await at.clock.advance(1_000)
  expect(await ui.find({ type: 'Text', text: /^Active in the last 30 minutes/ })).toBeDefined()
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 0 })

  leave(at)
  await setMaster($, '')
  await at.clock.advance(5_000)
  comeBack(at)
  await at.clock.advance(1_000)
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })
  await ui.unmount()
})

test('after a reload off screen the return is noticed', async ($, on) => {
  const at = masterWorld(on, SIX, [])
  at.panes = [{ id: 'sub-sessions', title: 'Sub-sessions', isShown: false, isFocused: false, isPlaced: false }]
  at.isOpenedShown = false
  await start($)
  await at.clock.advance(5_000)
  comeBack(at)
  await at.clock.advance(1_000)
  const ui = await mount($)
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })
  await ui.unmount()
})

test('while the app cannot tell its surfaces, the diagram stays', async ($, on) => {
  const at = masterWorld(on)
  const ui = await shown($, at)
  at.app.isFailing = true
  expect(await minuteOf(at)).toEqual({ looks: 120, liveReads: 120 })
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  await ui.unmount()
})

test('off while the list is being read takes the role back for good', async ($, on) => {
  const at = masterWorld(on, SIX, ['terminal'])
  await start($)
  await at.clock.advance(1_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Sub-sessions · / })).toBeDefined()

  // This read has the registry from before, and ends after the role check.
  at.listTakesMs = 2_000
  const asked = subs($)
  await at.clock.advance(100)
  at.listTakesMs = 0
  await setMaster($, 'off')
  await at.clock.advance(5_000)
  await asked
  expect(await ui.find({ type: 'Text', text: /^Active in the last 30 minutes/ })).toBeDefined()
  await at.clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: /^Sub-sessions · / })).toBe(undefined)
  await ui.unmount()
})
