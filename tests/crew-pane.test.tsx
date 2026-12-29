// How master agent's agents show: as circles around their master, in the
// details, and in /subs. All but the first part goes through the whole plugin.
import type { RenderSurface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { TYPES } from '../hooks/crew-guard'
import { memberStatus, withCrew } from '../hooks/crew-view'
import { drawDiagram } from '../hooks/diagram'
import { LOAD_MS } from '../hooks/frames'
import { stateText } from '../hooks/live'
import type { AgentType, AgentWork, Group, LiveStatus, Member } from '../types'
import { forgetfulState } from './crew-clear'
import { APP, BRIEF, GROUP, HOUR, LIVE, PROJECT, RECORDS, REGISTRY, SUB, T0, prompt, record, slashes, starts, status, world, type Engine, type On } from './world'

const CREW = 'C:/cfg/master-agents.txt'
const FOLDER = 'D:/code/shop'
const TOPIC = `${FOLDER}/docs/master-agent/2026-12-05-refunds`
const TODAY = '2026-12-05'
const ON = 'master-session:master-agent'
const line = (mode: string, id = 'conversation-1') => `${id}\t${TODAY}\t${mode}\n`

// ---------- one agent, and the group with agents ----------

const MEMBER: Member = {
  id: 'a1',
  conversation: 'own',
  type: 'implementer',
  task: 'refunds',
  address: 'refunds-name',
  folder: FOLDER,
  report: `${TOPIC}/01-implementer.md`,
  state: 'working',
  isGone: false,
  isMissing: false,
  reminders: 0,
  startedAt: T0 - 5 * 60_000,
  endedAt: null,
  context: { tokens: 100_000, window: 200_000, percent: 50 },
  messages: [{ id: 'sent-a1-1', direction: 'sent', peer: 'agent_a1', at: T0 - 5 * 60_000 }],
}
const IDLE: Member = {
  ...MEMBER,
  state: 'idle',
  endedAt: T0 - 60_000,
  messages: [...MEMBER.messages, { id: 'received-a1-2', direction: 'received', peer: 'agent_a1', at: T0 - 60_000 }],
}
const WORK: AgentWork = {
  files: [{ path: `${FOLDER}/src/refund.ts`, action: 'edit', at: T0 }],
  plan: [
    { content: 'Find it', status: 'completed' },
    { content: 'Fix it', status: 'in_progress' },
  ],
}
const info = (over: object) => ({ id: 'a1', tokenCount: 50_000, contextWindowSize: 200_000, ...over }) as never

test('an agent at work shows as a session does, without being one', () => {
  expect(memberStatus(MEMBER, info({}), WORK, APP, T0)).toMatchObject({
    id: 'a1',
    appId: 'agent_a1',
    title: 'implementer: refunds',
    cwd: FOLDER,
    state: 'working',
    why: null,
    steps: WORK.plan,
    files: [{ path: 'src/refund.ts', action: 'edit' }],
    context: { tokens: 50_000, window: 200_000, percent: 25 },
    report: MEMBER.report,
    // The brief it got is not a message in its queue.
    messages: [],
    at: T0,
  })
})

test('one that waits is idle, and its report is a message to this session', () => {
  const idle = memberStatus(IDLE, undefined, undefined, APP, T0)
  expect(idle).toMatchObject({
    state: 'idle',
    steps: [],
    files: [],
    context: MEMBER.context,
    messages: [{ id: 'received-a1-2', direction: 'sent', peer: APP, at: T0 - 60_000 }],
    at: T0 - 60_000,
  })
  expect(stateText(idle)).toBe('Took 4m')
  // Before its first reading the engine counts 0.
  expect(memberStatus(IDLE, info({ tokenCount: 0 }), undefined, APP, T0).context).toEqual(MEMBER.context)
})

test('one that failed needs a look', () => {
  const failed = memberStatus({ ...IDLE, state: 'failed', isGone: true }, undefined, WORK, APP, T0)
  expect(stateText(failed)).toBe('Stopped on an error')
  expect(failed.steps.map(step => step.status)).toEqual(['completed', 'in_progress'])
})

const OWN = status({ id: 'own', appId: APP, role: 'none', groups: [], title: 'shop', at: T0 })
const agent = (id: string, over: Partial<LiveStatus> = {}) =>
  status({ id, appId: `agent_${id}`, role: 'none', groups: [], title: id, at: T0, report: `${id}.md`, ...over })
const session = (id: string, over: Partial<LiveStatus> = {}) => status({ id, appId: `local_app-${id}`, title: id, at: T0, ...over })
type People = Omit<Group, 'dots'>
const NOBODY: People = { me: { role: 'none', groups: [] }, center: null, others: [] }
const ids = ({ others }: People) => others.map(one => one.id).sort()

test('without the mode the group stays the very same', () => {
  expect(withCrew(NOBODY, null)).toBe(NOBODY)
})

test('outside any group this session is the master in the middle of its agents', () => {
  const group = withCrew(NOBODY, { mode: 'keep', own: OWN, members: [agent('a1'), agent('a2')] })
  expect(group).toMatchObject({ me: { role: 'master' }, ownId: 'own', center: { id: 'own', role: 'master' }, crew: 'keep' })
  expect(ids(group)).toEqual(['a1', 'a2'])
})

test('a master keeps its sub-sessions beside its agents', () => {
  const before: People = { me: { role: 'master', groups: [APP] }, ownId: 'own', center: OWN, others: [session('web')] }
  const group = withCrew(before, { mode: 'task', own: OWN, members: [agent('a1')] })
  expect(group.me.groups).toEqual([APP])
  expect(ids(group)).toEqual(['a1', 'web'])
})

test('in a sub-session its own master is one more circle, and no other sub-session is', () => {
  const master = session('platform', { appId: GROUP, role: 'master' })
  const before: People = { me: { role: 'sub', groups: [GROUP] }, ownId: 'own', center: master, others: [OWN, session('web')] }
  const group = withCrew(before, { mode: 'keep', own: { ...OWN, role: 'sub' }, members: [agent('a1')] })
  expect(group.center).toMatchObject({ id: 'own', role: 'master', startedIn: GROUP })
  expect(ids(group)).toEqual(['a1', 'platform'])
  expect(ids(withCrew({ ...before, center: null }, { mode: 'keep', own: OWN, members: [] }))).toEqual([])
})

test('a sub-session that started sessions itself keeps its own master and those alone', () => {
  const own: LiveStatus = { ...OWN, role: 'master', startedIn: GROUP, startedTitles: ['by-name'] }
  const others = [
    session('platform', { appId: GROUP, role: 'master', at: T0 - 9 * HOUR }),
    session('search', { startedIn: GROUP }),
    session('mine', { startedIn: APP }),
    session('by-name'),
    session('unknown'),
  ]
  const before: People = { me: { role: 'master', groups: [GROUP, APP] }, ownId: 'own', center: own, others }
  const group = withCrew(before, { mode: 'keep', own, members: [agent('a1')] })
  expect(ids(group)).toEqual(['a1', 'by-name', 'mine', 'platform'])
  expect(group.center?.startedIn).toBe(GROUP)

  const members = Array.from({ length: 12 }, (_, at) => agent(`a${at}`, { state: 'working' }))
  const full = ids(withCrew(before, { mode: 'keep', own, members }))
  expect(full).toHaveLength(12)
  expect(full).toContain('platform')
})

test('at most 12 stand around it: who works or waits, then the latest, and always its own master', () => {
  const idle = Array.from({ length: 12 }, (_, at) => agent(`idle-${at}`, { at: T0 - at * 1000 }))
  const busy = [
    agent('works', { state: 'working', at: T0 - HOUR }),
    agent('failed', { state: 'waiting', why: 'error', at: T0 - HOUR }),
  ]
  const master = session('platform', { appId: GROUP, role: 'master', at: T0 - 9 * HOUR })
  const before: People = { me: { role: 'sub', groups: [GROUP] }, ownId: 'own', center: master, others: [OWN] }
  const shown = ids(withCrew(before, { mode: 'keep', own: OWN, members: [...idle, ...busy] }))
  expect(shown).toHaveLength(12)
  expect(shown).toEqual(expect.arrayContaining(['works', 'failed', 'platform', 'idle-0', 'idle-8']))
  expect(shown).not.toContain('idle-9')
})

// ---------- an agent's name in the drawing ----------

/** The words at each node of a drawing, line by line, with their heights. */
function wordsIn(source: string) {
  return source.split('<g class="node ').slice(1).map(node =>
    [...node.matchAll(/<text class="(name|mark|state)" x="[^"]*" y="([^"]*)">([^<]*)</g)].map(
      ([, kind = '', y = '', text = '']) => ({ kind, y: Number(y), text }),
    ),
  )
}
const sceneOf = (others: LiveStatus[], width = 320) => ({
  center: { ...OWN, role: 'master' as const }, others, ownId: 'own', dots: [], motion: 'still' as const, width, now: T0,
})

test('an agent has its type as its name, and its task on a line below', () => {
  const others = [agent('a1', { title: 'implementer: refunds' }), session('web', { title: 'implementer: refunds' })]
  const { source, alt } = drawDiagram(sceneOf(others))
  const [, ofAgent = [], ofSession = []] = wordsIn(source)
  expect(ofAgent.map(({ kind, text }) => [kind, text])).toEqual([['name', 'implementer'], ['mark', 'refunds'], ['state', 'Idle']])
  // A session of that very name is drawn as ever.
  expect(ofSession.map(({ kind, text }) => [kind, text])).toEqual([['name', 'implementer: r…'], ['state', 'Idle']])
  expect(alt).toContain('implementer: refunds: Idle. implementer: refunds: Idle.')
})

test('an agent without a task has no empty line', () => {
  const { source } = drawDiagram(sceneOf([agent('a1', { title: 'tester: ' })]))
  expect(wordsIn(source)[1]?.map(one => one.text)).toEqual(['tester', 'Idle'])
})

test('with 12 around the middle, three lines stay in their place at any width', () => {
  for (const width of [320, 420, 600]) {
    for (const count of [1, 2, 7, 12]) {
      const others = Array.from({ length: count }, (_, at) =>
        agent(`a${at}`, { title: `${TYPES[at % TYPES.length]}: the invoice totals of every month since March` }),
      )
      const { source, layout } = drawDiagram(sceneOf(others, width))
      const words = wordsIn(source).slice(1)
      layout.nodes.forEach((node, at) => {
        const lines = words[at] ?? []
        const { x, y, width: room, height } = node.label
        const type = others.find(one => one.id === node.id)?.title.split(':')[0] ?? ''
        expect(lines.map(one => one.text)).toEqual([type, expect.stringMatching(/^the .*…$/), 'Idle'])
        // On the wide side: a bold letter is about 0.6 of its size.
        expect(type.length * 0.6 * 12.5).toBeLessThan(room)
        for (const line of lines) {
          expect(line.y - 10).toBeGreaterThanOrEqual(y - 1)
          expect(line.y + 2).toBeLessThanOrEqual(y + height)
        }
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x + room).toBeLessThanOrEqual(width)
        for (const other of layout.nodes.slice(at + 1)) {
          const isApart = (a: typeof node.label, b: typeof node.label) =>
            a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
          const glow = ({ x, y, r }: typeof node) => ({ x: x - r - 7, y: y - r - 7, width: 2 * r + 14, height: 2 * r + 14 })
          expect(isApart(node.label, other.label)).toBe(true)
          expect(isApart(node.label, glow(other)) && isApart(glow(node), other.label)).toBe(true)
        }
      })
    }
  }
})

// ---------- the whole plugin ----------

const PLAIN = {
  [`${PROJECT}/conversation-1.jsonl`]: prompt('Hello'),
  [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'scratch'),
}
/** A master with a sub-session, which is on master agent's list as well in most tests. */
const MASTER = {
  [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') + starts(APP),
  [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
}
const WEB = status({ id: 'web', appId: 'local_app-web', groups: [APP], startedIn: APP, title: 'web-app', at: T0 })

type Options = {
  crew?: string
  files?: Record<string, string>
  surfaces?: RenderSurface[]
  pane?: boolean
  others?: LiveStatus[]
  /** The mode's list can't be read. */
  isLocked?: boolean
}

async function opened(
  $: Engine,
  on: On,
  { crew = '', files = PLAIN, surfaces = ['desktop'], pane, others = [], isLocked = false }: Options = {},
) {
  const user = { pick: '', isLocked, isStateLost: false }
  /** How often the pane's group was written. */
  const drawn = { count: 0 }
  on('state.set', { key: 'group' }, (_, e, next) => {
    drawn.count += 1
    return next(e)
  })
  on('state.get', { key: 'crew' }, (_, e, next) => (user.isStateLost ? ({ deny: 'EBUSY' } as never) : next(e)))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const question = (e.questions as { question: string }[])[0]?.question ?? ''
    return { result: { questions: e.questions, answers: user.pick ? { [question]: user.pick } : {} } } as never
  })
  on('fs.read', { path: /master-agents\.txt$/ }, (_, e, next) => (user.isLocked ? ({ deny: 'EBUSY' } as never) : next(e)))
  on('fs.exists', (_, e) => ({ value: slashes(e.path) === FOLDER || at.disk.has(slashes(e.path)) }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('prompt.compose', () => ({ sections: [] }))
  on('command.run', () => ({ text: 'The skill runs.' }))
  on('agent.spawn', (_, e) => {
    const id = `agent-${at.agents.length + 1}`
    at.agents.push({ id, type: e.subagentType, description: e.description, name: `${id}-name`, status: 'running', cwd: FOLDER, label: '', startTime: at.clock.now() })
    return { model: 'claude-opus-5-5', agentId: id }
  })
  on('agent.report', (_, e) => ({ text: e.text, review: 'none' }) as never)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  const state = forgetfulState(on)
  const at = world(on, { files, pane })
  at.put(CREW, crew)
  for (const one of others) at.put(`${LIVE}/${one.appId}.json`, JSON.stringify(one))
  await $.session.start({ cwd: FOLDER, surface: surfaces[0] ?? 'desktop', isInteractive: true } as never)
  await at.clock.advance(2_000)

  return Object.assign(at, { user, drawn, state })
}
type World = Awaited<ReturnType<typeof opened>>

const call = ($: Engine, args: Record<string, unknown>) => $.tool.call(args as Parameters<typeof $.tool.call>[0])
const run = async ($: Engine, command: string, args = '') =>
  (await $.command.run({ command, args } as Parameters<typeof $.command.run>[0])).text
const subs = ($: Engine, args = '') => run($, 'subs', args)

/** What the engine raises, and does, for a /clear or a resume of another conversation. */
async function swapTo($: Engine, at: World, id: string, source: 'clear' | 'resume' = 'clear', sessionId = at.session.id) {
  at.session.id = id
  await $.session.end({ reason: source, sessionId, resume: { sessionId } } as never)
  at.state.empty()
  await $.classic.SessionStart({ source })
}

const reportOf = (type: AgentType, number: string) => `${TOPIC}/${number}-${type}.md`
const briefFor = (type: AgentType, number: string) => `Folder: .\nHandover file: ${reportOf(type, number)}`
async function begin($: Engine, type: AgentType, task: string, number = '01') {
  const { agentId, deny } = await $.agent.spawn({
    tool_use_id: `toolu_${number}`,
    subagentType: `master-session:${type}`,
    description: task,
    prompt: briefFor(type, number),
    background: false,
    fork: false,
  } as unknown as Parameters<typeof $.agent.spawn>[0])
  if (agentId === undefined) throw new Error(`The ${type} did not start: ${deny}`)

  return agentId
}
async function finish($: Engine, at: World, agentId: string, type: AgentType, number = '01', how = 'completed') {
  at.put(reportOf(type, number), '## Asked\nThe refund.')
  await $.agent.report({ agentId, subagentType: `master-session:${type}`, status: how, text: 'Done.' } as never)
}

const mount = ($: Engine) =>
  $.ui.mount({
    plugin: 'master-session',
    component: 'Pane',
    requestId: 'sub-sessions',
    surface: 'desktop',
    props: {
      title: 'Master agent',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })
type Ui = Awaited<ReturnType<typeof mount>>
const textsOf = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(one => one.text)
const drawingOf = async (ui: Ui) => (await ui.findAll({ type: 'Svg' })).find(one => one.props.isInteractive)?.props
const altOf = async (ui: Ui) => String((await drawingOf(ui))?.alt)
const nodesOf = async (ui: Ui) =>
  (await ui.findAll({ type: 'Button' })).map(one => one.key ?? '').filter(key => key.startsWith('node:')).sort()
/** Long enough for a change to be seen and its drawing to take the other's place. */
const redrawn = (at: World) => at.clock.advance(500 + LOAD_MS + 100)

// ---------- circles ----------

test('its agents stand around this session, and a kept one stays while it waits', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  expect(await altOf(ui)).toBe('Session group. Master scratch, this session: Idle.')

  const one = await begin($, 'implementer', 'refunds')
  await begin($, 'explorer', 'invoices', '02')
  await redrawn(at)
  expect(await altOf(ui)).toContain('implementer: refunds: Working. explorer: invoices: Working.')
  expect(await nodesOf(ui)).toEqual(['node:agent-1', 'node:agent-2', 'node:conversation-1'])
  expect(await textsOf(ui)).toContain('2 working, 0 waiting, 0 idle')

  await finish($, at, one, 'implementer')
  await at.clock.advance(2 * 60_000)
  expect(await nodesOf(ui)).toContain('node:agent-1')
  expect(await textsOf(ui)).toContain('1 working, 0 waiting, 1 idle')
  await ui.unmount()
})

test('a per-task agent leaves a minute after its end', async ($, on) => {
  const at = await opened($, on, { crew: line('task') })
  const ui = await mount($)
  const id = await begin($, 'implementer', 'refunds')
  await finish($, at, id, 'implementer')
  await at.clock.advance(58_000)
  expect(await nodesOf(ui)).toContain('node:agent-1')
  await at.clock.advance(4_000)
  expect(await nodesOf(ui)).toEqual(['node:conversation-1'])
  await ui.unmount()
})

test("an agent's steps show in its circle as it works", async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  const agentId = await begin($, 'implementer', 'refunds')
  await call($, { tool: 'TodoWrite', todos: WORK.plan, agentId })
  await redrawn(at)
  expect(await altOf(ui)).toContain('implementer: refunds: Working, 1 of 2 steps done.')
  await ui.unmount()
})

/** A session that the app does not list, or not yet. */
const UNLISTED = { [`${PROJECT}/conversation-1.jsonl`]: prompt('Hello') }

const dotsBothWays = async ($: Engine, on: On, files: Record<string, string>) => {
  const at = await opened($, on, { crew: line('keep'), files })
  const ui = await mount($)
  /** The dots seen since the last look, by where each one goes. */
  const dots = async () => {
    await at.clock.advance(1_000)
    const { source } = (await drawingOf(ui)) ?? {}
    const found = [...String(source).matchAll(/class="dot" style="--from:translate\(([^)]*)\);--to:translate\(([^)]*)\)/g)]
    await at.clock.advance(10_000)
    expect(String((await drawingOf(ui))?.source)).not.toContain('class="dot"')
    return found.map(([, from = '', to = '']) => `${from} to ${to}`)
  }
  const id = await begin($, 'implementer', 'refunds')
  const [out, ...none] = await dots()
  expect(none).toEqual([])
  const [from, to] = (out ?? '').split(' to ')

  await finish($, at, id, 'implementer')
  expect(await dots()).toEqual([`${to} to ${from}`])

  await call($, { tool: 'SendMessage', to: id, message: briefFor('implementer', '02') })
  expect(await dots()).toEqual([out])
  await ui.unmount()
}
test('a dot goes out with a brief and with more work, and comes back with a report', ($, on) => dotsBothWays($, on, PLAIN))
test('so it does in a session that the app does not list', ($, on) => dotsBothWays($, on, UNLISTED))

test('a new name of this session shows, as the app has it', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1'], 'refund desk'))
  await at.clock.advance(31_000)
  expect(await altOf(ui)).toContain('Master refund desk, this session')
  await ui.unmount()
})

test('a master shows its sub-sessions beside its agents', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: MASTER, others: [WEB] })
  const ui = await mount($)
  await begin($, 'implementer', 'refunds')
  await redrawn(at)
  expect(await nodesOf(ui)).toEqual(['node:agent-1', 'node:conversation-1', 'node:web'])
  await ui.unmount()
})

test('a sub-session in the mode stands in the middle, with its own master around it', async ($, on) => {
  const others = [
    status({ id: 'master-conversation', appId: GROUP, role: 'master', startedIn: null, title: 'platform', at: T0 }),
    status({ id: 'search', appId: 'local_app-search', startedIn: GROUP, title: 'search', at: T0 }),
  ]
  const at = await opened($, on, { crew: line('keep'), files: SUB, others })
  const ui = await mount($)
  await begin($, 'implementer', 'refunds')
  await redrawn(at)
  expect(await altOf(ui)).toBe(
    'Session group. Master billing-api, this session: Idle. implementer: refunds: Working. Master platform: Idle.',
  )
  await ui.unmount()
})

test('of a crowded group, a sub-session that started one shows that one and its own master', async ($, on) => {
  const others = [
    status({ id: 'master-conversation', appId: GROUP, role: 'master', startedIn: null, title: 'platform', at: T0 - HOUR }),
    ...Array.from({ length: 13 }, (_, n) =>
      status({ id: `sibling-${n}`, appId: `local_app-${n}`, startedIn: GROUP, title: `sibling ${n}`, at: T0 }),
    ),
    { ...WEB, at: T0 - HOUR },
  ]
  const files = { ...SUB, [`${PROJECT}/conversation-1.jsonl`]: BRIEF + starts(APP) }
  await opened($, on, { crew: line('keep'), files, others })
  const ui = await mount($)
  expect(await nodesOf(ui)).toEqual(['node:conversation-1', 'node:master-conversation', 'node:web'])
  await ui.unmount()
})

test('nothing of an agent is written to disk but what the status file held before', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: MASTER })
  const id = await begin($, 'implementer', 'refunds')
  await at.clock.advance(5_000)
  await finish($, at, id, 'implementer')
  await call($, { tool: 'TodoWrite', todos: WORK.plan })
  await at.clock.advance(5_000)

  expect([...at.disk.keys()].filter(path => path.startsWith(LIVE))).toEqual([`${LIVE}/${APP}.json`])
  expect(at.last()).toMatchObject({ role: 'master', messages: [] })
  expect(at.writes.filter(one => /agent_|handover|01-implementer/.test(one.text))).toEqual([])
})

// ---------- the pane ----------

test('the pane opens when the mode is turned on, also outside any group', async ($, on) => {
  const at = await opened($, on)
  expect(at.panes).toEqual([])
  at.user.pick = 'Keep them'
  await run($, ON)
  await at.clock.advance(2_000)
  expect(at.panes).toMatchObject([{ id: 'sub-sessions', title: 'Master agent' }])

  const ui = await mount($)
  expect((await textsOf(ui)).filter(one => one !== '')).toEqual([
    'Master agent: Keep them',
    '0 working, 0 waiting, 0 idle',
    'Click a circle to see its details.',
  ])
  await run($, 'agent-mode', 'task')
  await at.clock.advance(1_000)
  expect(await textsOf(ui)).toContain('Master agent: Per task')
  await ui.unmount()
})

test('a choice made at the first agent shows, when the first box was closed', async ($, on) => {
  const at = await opened($, on)
  await run($, ON)
  await at.clock.advance(1_000)
  const ui = await mount($)
  expect(await textsOf(ui)).toContain('Master agent')

  at.user.pick = 'Keep them'
  await begin($, 'implementer', 'refunds')
  await at.clock.advance(1_000)
  expect(await textsOf(ui)).toContain('Master agent: Keep them')
  await ui.unmount()
})

test('it opens once: closed by the person, it stays closed until the mode is turned on again', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  expect(at.panes).toMatchObject([{ title: 'Master agent' }])
  at.panes = []
  await run($, 'agent-mode', 'task')
  await $.turn.start({ text: 'Next', turnId: 't1' })
  await at.clock.advance(60_000)
  expect(at.panes).toEqual([])

  await run($, ON, 'off')
  await at.clock.advance(1_000)
  expect(at.panes).toEqual([])
  await run($, ON)
  await at.clock.advance(1_000)
  expect(at.panes).toMatchObject([{ title: 'Master agent' }])
})

for (const [name, options] of [
  ['in a terminal', { surfaces: ['terminal'] }],
  ['while it is turned off', { pane: false }],
] as const) {
  test(`the pane does not open ${name}`, async ($, on) => {
    const at = await opened($, on, { ...options, surfaces: 'surfaces' in options ? [...options.surfaces] : undefined })
    await run($, ON)
    await begin($, 'implementer', 'refunds').catch(() => undefined)
    await at.clock.advance(60_000)
    expect(at.opens).toBe(0)
  })
}

test('before the user has chosen, the heading names the mode alone', async ($, on) => {
  await opened($, on, { crew: line('ask') })
  const ui = await mount($)
  expect(await textsOf(ui)).toContain('Master agent')
  await ui.unmount()
})

test("an agent's circle opens its details, with its handover file in place of subagents", async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  const agentId = await begin($, 'implementer', 'refunds')
  await call($, { tool: 'TodoWrite', todos: WORK.plan, agentId })
  await call($, { tool: 'Edit', file_path: `${FOLDER}/src/refund.ts`, old_string: 'a', new_string: 'b', agentId })
  Object.assign(at.agents[0] as object, { tokenCount: 50_000, contextWindowSize: 200_000 })
  await redrawn(at)
  await ui.press({ key: 'node:agent-1' })

  const texts = await textsOf(ui)
  const order = ['implementer: refunds', 'Working', FOLDER, 'Tasks', '1 of 2 done', 'Files', 'edit src/refund.ts', 'Latest handover file', reportOf('implementer', '01'), 'Context 25% full, 50k of 200k tokens']
  expect(texts.filter(one => order.includes(one))).toEqual(order)
  expect(texts).not.toContain('Subagents')
  expect(await ui.find({ key: 'open-session' })).toBe(undefined)

  // More work: the details stay open and follow.
  await finish($, at, agentId, 'implementer')
  await call($, { tool: 'SendMessage', to: agentId, message: briefFor('implementer', '02') })
  await at.clock.advance(1_000)
  expect(await textsOf(ui)).toContain(reportOf('implementer', '02'))
  await ui.unmount()
})

test('the details of this session leave out its agents, which have circles', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: MASTER })
  at.agents.push({ id: 'other', type: 'Explore', description: 'Look around', name: '', status: 'running', cwd: FOLDER, label: '', startTime: T0 })
  const ui = await mount($)
  await begin($, 'implementer', 'refunds')
  await redrawn(at)
  await ui.press({ key: 'node:conversation-1' })
  const texts = await textsOf(ui)
  expect(texts).toContain('Subagents')
  expect(texts).toContain('Look around')
  expect(texts).not.toContain('refunds')
  // Other sessions read of them as before.
  await call($, { tool: 'TodoWrite', todos: WORK.plan })
  await at.clock.advance(2_000)
  expect(at.last().agents.map(one => one.title).sort()).toEqual(['Look around', 'refunds'])
  await ui.unmount()
})

test('files and memory of an agent are followed while its details are open', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  for (let n = 1; n <= 8; n += 1) await begin($, 'implementer', `part ${n}`, `0${n}`)
  // The dots of their briefs are over by then.
  await at.clock.advance(10_000)
  /** Ten seconds in which every agent edits and its memory fills. */
  const work = async () => {
    at.drawn.count = 0
    for (let n = 0; n < 20; n += 1) {
      for (const one of at.agents as { id: string; tokenCount?: number; contextWindowSize?: number }[]) {
        Object.assign(one, { tokenCount: (one.tokenCount ?? 10_000) + 500, contextWindowSize: 200_000 })
        await call($, { tool: 'Edit', file_path: `${FOLDER}/src/a.ts`, old_string: 'a', new_string: 'b', agentId: one.id })
      }
      await at.clock.advance(500)
    }
    return at.drawn.count
  }
  expect(await work()).toBe(0)

  await ui.press({ key: 'node:agent-1' })
  await at.clock.advance(500)
  expect(await textsOf(ui)).toContain('Context 10% full, 20k of 200k tokens')
  expect(await textsOf(ui)).toContain('edit src/a.ts')
  expect(await work()).toBe(20)
  expect(await textsOf(ui)).toContain('Context 15% full, 30k of 200k tokens')
  await ui.unmount()
})

test('more work starts with no task list, and gives the old one back when it does not arrive', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  const agentId = await begin($, 'implementer', 'refunds')
  await call($, { tool: 'TodoWrite', todos: [{ content: 'Fix it', status: 'completed' }], agentId })
  await finish($, at, agentId, 'implementer')
  await redrawn(at)
  expect(await altOf(ui)).toContain('refunds: Took 0s, 1 of 1 steps done.')

  at.toolResult = { result: { success: false } }
  await call($, { tool: 'SendMessage', to: agentId, message: briefFor('implementer', '02') })
  await redrawn(at)
  expect(await altOf(ui)).toContain('refunds: Took 0s, 1 of 1 steps done.')

  at.toolResult = { result: 'ok' }
  await call($, { tool: 'SendMessage', to: agentId, message: briefFor('implementer', '02') })
  await redrawn(at)
  expect(await altOf(ui)).toEndWith('refunds: Working.')
  await ui.unmount()
})

for (const [name, isLost] of [
  ['its folder is gone', (at: World) => void (at.isFolderLost = true)],
  ['its agents cannot be read', (at: World) => void (at.user.isStateLost = true)],
] as const) {
  test(`the pane and /subs go on when ${name}`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep'), files: MASTER, others: [WEB] })
    const ui = await mount($)
    await begin($, 'implementer', 'refunds')
    await redrawn(at)
    isLost(at)
    at.put(`${LIVE}/${WEB.appId}.json`, JSON.stringify({ ...WEB, state: 'working', at: at.clock.now() }))
    await redrawn(at)
    expect(await altOf(ui)).toContain('implementer: refunds: Working. web-app: Working.')
    expect(await subs($)).toStartWith('1 agent, 1 session: 2 working')
    await ui.unmount()
  })
}

test('its agents are followed still when its folder is gone', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  const id = await begin($, 'implementer', 'refunds')
  await redrawn(at)
  at.isFolderLost = true
  await finish($, at, id, 'implementer')
  await redrawn(at)
  expect(await altOf(ui)).toContain('refunds: Took')
  await ui.unmount()
})

test('/subs answers when the folder was gone from the start', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), surfaces: ['terminal'] })
  at.isFolderLost = true
  expect(await subs($)).toBe('No other session was active in the last 30 minutes.')
})

test('off gives a session outside any group its list back', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  await begin($, 'implementer', 'refunds')
  await redrawn(at)
  await run($, ON, 'off')
  await at.clock.advance(1_000)

  expect(await drawingOf(ui)).toBe(undefined)
  const texts = await textsOf(ui)
  expect(texts).toContain('Active in the last 30 minutes · 0')
  expect(texts).toContain('Subagents · 1')
  expect(at.panes).toMatchObject([{ title: 'Sessions' }])
  await ui.unmount()
})

test('off gives a sub-session the diagram of its group back', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: SUB })
  const ui = await mount($)
  await begin($, 'implementer', 'refunds')
  await redrawn(at)
  await run($, ON, 'off')
  await redrawn(at)

  expect(await altOf(ui)).toContain('billing-api, this session: Idle.')
  expect(await altOf(ui)).not.toContain('refunds')
  const texts = await textsOf(ui)
  expect(texts).toContain('Session group')
  expect(texts).toContain('Click a session to see its details.')
  expect(at.panes).toMatchObject([{ title: 'Session group' }])
  // Once for the mode, and once for its new title.
  expect(at.opens).toBe(2)
  await ui.unmount()
})

for (const [name, files] of [['a sub-session', SUB], ['a master', MASTER]] as const) {
  test(`off leaves a pane closed that the person closed, in ${name}`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep'), files })
    expect(at.opens).toBe(1)
    at.panes = []
    await at.clock.advance(1_000)
    await run($, ON, 'off')
    await $.turn.start({ text: 'Next', turnId: 't1' })
    await at.clock.advance(60_000)
    expect(at.opens).toBe(1)
  })
}

test('master session in its place shows what a master shows', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  await run($, 'master-session:master-session')
  await at.clock.advance(2_000)
  expect(at.disk.get(REGISTRY)?.text).toBe(`conversation-1\t${TODAY}\n`)
  expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
  const ui = await mount($)
  expect(await textsOf(ui)).toContain('Session group')
  await ui.unmount()
})

test('a pane that was closed opens again for master session, which is another mode', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  at.panes = []
  await run($, 'master-session:master-session')
  await at.clock.advance(2_000)
  expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
})

test('after a /clear the diagram stays, before the app knows the new conversation and after', async ($, on) => {
  // At first the app does not list the session at all.
  const at = await opened($, on, { crew: line('keep'), files: UNLISTED })
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1'], 'scratch'))
  await $.turn.start({ text: 'Hello', turnId: 't0' })
  await at.clock.advance(1_000)
  const ui = await mount($)
  await swapTo($, at, 'conversation-2')
  await at.clock.advance(5_000)
  expect(await nodesOf(ui)).toEqual(['node:conversation-2'])
  expect(await textsOf(ui)).toContain('Master agent: Keep them')

  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1', 'conversation-2'], 'scratch'))
  await $.turn.start({ text: 'Next', turnId: 't1' })
  await at.clock.advance(5_000)
  expect(await textsOf(ui)).toContain('Master agent: Keep them')
  expect(at.opens).toBe(1)
  await run($, ON, 'off')
  await at.clock.advance(1_000)
  expect(await drawingOf(ui)).toBe(undefined)
  await ui.unmount()
})

test('an agent at work during a /clear stays in the diagram, with its tasks and files', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  const agentId = await begin($, 'implementer', 'refunds')
  const waits = await begin($, 'explorer', 'invoices', '02')
  await finish($, at, waits, 'explorer', '02')
  await call($, { tool: 'TodoWrite', todos: [{ content: 'Find it', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }], agentId })
  await call($, { tool: 'Edit', file_path: `${FOLDER}/src/refund.ts`, old_string: 'a', new_string: 'b', agentId })
  await redrawn(at)
  const before = await subs($, 'refunds')
  expect(before).toContain('Fix it')
  expect(before).toContain('refund.ts')

  await swapTo($, at, 'conversation-2')
  await redrawn(at)
  expect(await nodesOf(ui)).toEqual(['node:agent-1', 'node:conversation-2'])
  expect(await subs($, 'refunds')).toBe(before)
  // What it does next comes on top.
  await call($, { tool: 'Read', file_path: `${FOLDER}/src/money.ts`, agentId })
  await redrawn(at)
  const after = await subs($, 'refunds')
  for (const part of ['Fix it', 'refund.ts', 'money.ts']) expect(after).toContain(part)
  await finish($, at, agentId, 'implementer')
  await at.clock.advance(61_000)
  expect(await nodesOf(ui)).toEqual(['node:conversation-2'])
  await ui.unmount()
})

test('outside the mode what subagents did is left behind at a /clear, as ever', async ($, on) => {
  let works: unknown
  on('state.set', { key: 'agentWork' }, (_, e, next) => {
    works = e.value
    return next(e)
  })
  const at = await opened($, on)
  await call($, { tool: 'Edit', file_path: `${FOLDER}/src/a.ts`, old_string: 'a', new_string: 'b', agentId: 'b1' })
  await swapTo($, at, 'conversation-2')
  await call($, { tool: 'Edit', file_path: `${FOLDER}/src/b.ts`, old_string: 'a', new_string: 'b', agentId: 'b1' })
  const found = JSON.stringify(works)
  expect(found).toContain('b.ts')
  expect(found).not.toContain('a.ts')
})

test('while the list cannot be read the mode is off for the pane and /subs', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: MASTER, others: [WEB], isLocked: true })
  const ui = await mount($)
  expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
  expect(await textsOf(ui)).toContain('Session group')
  expect(await subs($)).toBe('1 session: 1 idle\n\nIdle: web-app')

  at.user.isLocked = false
  await at.clock.advance(31_000)
  expect(await textsOf(ui)).toContain('Master agent: Keep them')
  await ui.unmount()
})

test('one failed read leaves the mode as it was', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  await begin($, 'implementer', 'refunds')
  at.user.isLocked = true
  expect(await subs($)).toStartWith('1 agent: 1 working')
  at.user.isLocked = false
  await at.clock.advance(1_000)
  expect(await textsOf(ui)).toContain('Master agent: Keep them')
  expect(at.panes).toMatchObject([{ title: 'Master agent' }])
  await ui.unmount()
})

test('a resume into another conversation ends the mode there at once', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  at.session.id = 'conversation-9'
  // The pane may look before the event comes.
  await at.clock.advance(500)
  await swapTo($, at, 'conversation-9', 'resume', 'conversation-1')
  await at.clock.advance(2_000)
  expect(await drawingOf(ui)).toBe(undefined)
  await ui.unmount()
})

test('/subs asks the list again, whatever the pane knew', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: MASTER, others: [WEB], surfaces: ['terminal'] })
  expect(await subs($)).toStartWith('No agents yet')
  at.put(CREW, '')
  expect(await subs($)).toBe('1 session: 1 idle\n\nIdle: web-app')
})

test('a shown pane of a session without the mode reads the list no more once it has its role', async ($, on) => {
  const at = await opened($, on, { files: MASTER, others: [WEB] })
  let looked = 0
  at.whenAgentsAsked = async () => void (looked += 1)
  at.fsCalls.length = 0
  await at.clock.advance(60_000)
  expect(at.panes).toMatchObject([{ isShown: true }])
  expect(at.fsCalls.filter(one => one === `read ${CREW}`)).toEqual([])
  expect(looked).toBe(0)

  // Also while the app does not list the new conversation of a /clear.
  await swapTo($, at, 'conversation-2')
  await at.clock.advance(60_000)
  expect(at.panes).toMatchObject([{ isShown: true }])
  expect(at.fsCalls.filter(one => one === `read ${CREW}`)).toHaveLength(1)
})

test('after a /clear a session in the mode reads the list once more, listed by the app or not', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const ui = await mount($)
  await swapTo($, at, 'conversation-2')
  at.fsCalls.length = 0
  await at.clock.advance(60_000)
  expect(at.fsCalls.filter(one => one === `read ${CREW}`).length).toBeLessThanOrEqual(1)
  expect(await textsOf(ui)).toContain('Master agent: Keep them')
  await ui.unmount()
})

test('an idle crew is not drawn again and again', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const id = await begin($, 'implementer', 'refunds')
  await finish($, at, id, 'implementer')
  await at.clock.advance(5_000)
  expect(at.drawn.count).toBeGreaterThan(0)
  at.drawn.count = 0
  await at.clock.advance(60_000)
  expect(at.drawn.count).toBe(0)
})

// ---------- /subs ----------

for (const surface of ['desktop', 'terminal'] as const) {
  test(`/subs lists the agents, on ${surface}`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep'), surfaces: [surface] })
    expect(await subs($)).toBe('No agents yet.')

    const agentId = await begin($, 'implementer', 'refunds')
    await call($, { tool: 'TodoWrite', todos: WORK.plan, agentId })
    const other = await begin($, 'explorer', 'invoices', '02')
    await finish($, at, other, 'explorer', '02')
    expect(await subs($)).toBe(
      '2 agents: 1 working, 1 idle\n\n▸ implementer: refunds 1/2: Fix it\n\nIdle: explorer: invoices',
    )
    expect(await subs($, 'refunds')).toBe(
      [
        '▸ implementer: refunds: working  \nFolder: D:/code/shop',
        'Tasks: 1 of 2 done  \n✓ Find it  \n▸ Fix it',
        'Handover file: …/docs/master-agent/2026-12-05-refunds/01-implementer.md',
      ].join('\n\n'),
    )
    expect(await subs($, 'nobody')).toBe('No agent or session called "nobody" here.')
    expect(await subs($, 'i')).toBe('2 match "i": implementer: refunds, explorer: invoices')
  })
}

test('/subs counts one agent, and sessions apart from agents', async ($, on) => {
  await opened($, on, { crew: line('keep'), files: MASTER, others: [WEB], surfaces: ['terminal'] })
  expect(await subs($)).toBe('No agents yet, 1 session: 1 idle\n\nIdle: web-app')
  await begin($, 'implementer', 'refunds')
  expect(await subs($)).toBe(
    '1 agent, 1 session: 1 working, 1 idle\n\n▸ implementer: refunds: working\n\nIdle: web-app',
  )
})

test('/subs in a sub-session in the mode stars its own master', async ($, on) => {
  await opened($, on, { crew: line('keep'), files: SUB })
  await begin($, 'implementer', 'refunds')
  expect(await subs($)).toMatch(/^1 agent, 1 session: .*\n\n★ platform: .*\n▸ implementer: refunds: working$/)
})

test('/subs off and on answer as ever, and off leaves the text', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  expect(await subs($, 'off')).toBe('The pane is off in every session. Turn it back on with /subs on.')
  expect(at.panes).toEqual([])
  expect(await subs($)).toBe('No agents yet.\n\nThe pane is off. Turn it on with /subs on.')
  expect(await subs($, 'on')).toBe('The pane is on.')
  expect(at.panes).toMatchObject([{ title: 'Master agent' }])
})
