import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import type { Me, WorkView } from '../types'

import {
  STARTS_SESSIONS,
  applyPlan,
  groupOfHead,
  groupsIn,
  mastersIn,
  parseTranscript,
  startedTitles,
  progressOf,
  stepsOf,
} from '../hooks/parse'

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

const GROUP = 'local_00000000-0000-4000-8000-000000000001'

const view = (over: Partial<WorkView>): WorkView => ({
  id: 'abc',
  kind: 'session',
  role: 'sub',
  title: 'billing-api',
  cwd: 'D:/code/shop',
  status: 'working',
  isActive: true,
  done: 2,
  total: 4,
  percent: 0.5,
  current: 'Add refund endpoint',
  steps: [],
  finished: [],
  queued: 0,
  folders: ['scripts'],
  files: [{ path: 'scripts/refunds.ts', action: 'write', at: 1 }],
  ...over,
})

/** Seeds the mod's state as its atoms keep it: under their shape tags. */
function seed(on: On, state: {
  sessions?: WorkView[]
  me?: Me
}) {
  on('state.get', (_, e, next) => {
    if (e.key === 'sessions' && state.sessions) {
      return { value: { value: { shape: 'sessions-4', value: state.sessions }, version: 1 } }
    }
    if (e.key === 'me' && state.me) {
      return { value: { value: { shape: 'me-1', value: state.me }, version: 1 } }
    }
    return next(e)
  })
}

test('in a master, the pane lists its sub-sessions with step, folder, file and percent', async ($, on) => {
  seed(on, { sessions: [view({})], me: { role: 'master', groups: [GROUP] } })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Sub-sessions/ }))?.text).toBe('Sub-sessions · 1')
    expect((await ui.find({ type: 'Text', text: /billing-api/ }))?.text).toBe('billing-api')
    expect((await ui.find({ type: 'Text', text: /Add refund endpoint/ }))?.text).toBe('Add refund endpoint')
    expect((await ui.find({ type: 'Text', text: /^Working$/ }))?.text).toBe('Working')
    expect((await ui.find({ type: 'Text', text: /^in / }))?.text).toBe('in scripts')
    expect((await ui.find({ type: 'Text', text: /refunds/ }))?.text).toBe('write scripts/refunds.ts')
    await ui.unmount()
  }
})

test('in a sub-session, the pane shows the master first, then the other sub-sessions', async ($, on) => {
  seed(on, {
    sessions: [
      view({ id: 'm', role: 'master', title: 'platform master' }),
      view({ id: 's', title: 'Checkout UI' }),
    ],
    me: { role: 'sub', groups: [GROUP] },
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Master$/ }))?.text).toBe('Master')
  expect((await ui.find({ type: 'Text', text: /platform master/ }))?.text).toBe('platform master')
  expect((await ui.find({ type: 'Text', text: /^Other sub-sessions/ }))?.text).toBe(
    'Other sub-sessions · 1',
  )
  await ui.unmount()
})

test('with nothing to show, the pane says so', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /No other session/ }))?.text).toBe(
    'No other session was active. Register a master with /master-session:master-session to follow a group here.',
  )
  expect(await ui.find({ type: 'Text', text: /^Subagents/ })).toBe(undefined)
  await ui.unmount()
})

test('a sub-session is asked to keep its task list; other sessions are not', async ($, on) => {
  let role: Me['role'] = 'sub'
  on('state.get', (_, e, next) =>
    e.key === 'me'
      ? { value: { value: { shape: 'me-1', value: { role, groups: [GROUP] } }, version: 1 } }
      : next(e),
  )
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  const input = {
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  }

  const asSub = await $.prompt.compose(input)
  expect(asSub.sections.map(s => s.id)).toEqual(['intro', 'master-session:sub-session'])

  role = 'master'
  const asMaster = await $.prompt.compose(input)
  expect(asMaster.sections.map(s => s.id)).toEqual(['intro'])
})

test("a sub-session's group is read from the app's brief in its first prompt", async () => {
  const brief = [
    'Background (from the session that started this one): ...',
    `Shared notes folder for this group of sessions (outside the repo): C:\\Users\\a\\Claude-Data\\side-session-notes\\${GROUP}`,
  ].join('\n')
  const head = [
    JSON.stringify({ type: 'bridge-session', sessionId: 's' }),
    JSON.stringify({ type: 'user', message: { content: brief } }),
  ].join('\n')
  expect(groupOfHead(head)).toBe(GROUP)

  // Started by a first message from the master: the sender's id is the group.
  const messaged = JSON.stringify({
    type: 'user',
    message: {
      content: `Another Claude session sent a message:
<cross-session-message from="${GROUP}" from-name="master">
Review the plan.`,
    },
  })
  expect(groupOfHead(messaged)).toBe(GROUP)

  // A brief quoted later, in a tool result, makes no sub-session.
  const quoted = [
    JSON.stringify({ type: 'user', message: { content: 'hi' } }),
    JSON.stringify({ type: 'user', message: { content: 'go on' } }),
    JSON.stringify({ type: 'user', message: { content: 'and more' } }),
    JSON.stringify({ type: 'user', message: { content: brief } }),
  ].join('\n')
  expect(groupOfHead(quoted)).toBe(null)
})

test("another session's message is a brief only when it opens the session's first conversation", () => {
  const row = (type: string, content: unknown) => JSON.stringify({ type, message: { content } })
  const message = (text: string) =>
    row('user', `Another Claude session sent a message:\n<cross-session-message from="${GROUP}" from-name="web-app">\n${text}`)
  const brief = `Shared notes folder for this group of sessions: C:\\notes\\side-session-notes\\${GROUP}`
  const head = (...rows: string[]) => [JSON.stringify({ type: 'bridge-session' }), ...rows].join('\n')

  expect(groupOfHead(head(message('Review the plan.')))).toBe(GROUP)
  expect(groupOfHead(head(row('user', 'hi'), message('Done')))).toBe(null)
  expect(groupOfHead(head(row('user', 'hi'), row('user', 'go on'), message('Done')))).toBe(null)
  // Nor one that quotes a brief.
  expect(groupOfHead(head(row('user', 'hi'), message(brief)))).toBe(null)
  // A prompt with a picture is a list, and comes first all the same.
  expect(groupOfHead(head(row('user', [{ type: 'text', text: 'look' }]), message('Done')))).toBe(null)
  expect(groupOfHead(head(row('assistant', []), message('Done')))).toBe(null)

  // In a conversation not known to be the first, no message counts; the app's own brief does.
  expect(groupOfHead(head(message('Review the plan.')), false)).toBe(null)
  expect(groupOfHead(head(message(brief)), false)).toBe(null)
  expect(groupOfHead(head(row('user', 'hi'), row('user', brief)), false)).toBe(GROUP)
})

test('group mentions, start_session calls and the registry are found', async () => {
  const line = JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          name: 'mcp__ccd_session__start_session',
          input: { initiation: 'user_asked', title: 'Checkout "UI"', prompt: 'go {x}' },
        },
        { type: 'tool_use', name: 'Read', input: { file_path: `C:\\x\\side-session-notes\\${GROUP}\\a.md` } },
      ],
    },
  })
  expect(groupsIn(line)).toEqual([GROUP])
  expect(line.includes(STARTS_SESSIONS)).toBe(true)
  expect(startedTitles(line)).toEqual(['Checkout "UI"'])
  expect([...mastersIn('11111111-2222-4333-8444-555555555555\t2026-12-05\n\nbad id\t1\n')]).toEqual([
    '11111111-2222-4333-8444-555555555555',
  ])
})

test('update_plan is replayed: a list, then advances', async () => {
  const tool = 'mcp__ccd_turn__update_plan'
  let plan = applyPlan([], tool, {
    items: [
      { content: 'a', status: 'in_progress' },
      { content: 'b', status: 'pending' },
      { content: 'c', status: 'pending' },
    ],
  })
  plan = applyPlan(plan, tool, { advance: true })
  expect(progressOf(plan, false)).toEqual({ done: 1, total: 3, percent: 1 / 3, current: 'b' })
  plan = applyPlan(plan, tool, { advance: true })
  // The turn ended on the last step: the app checks it off.
  expect(progressOf(plan, true).percent).toBe(1)
})

test('a transcript tail gives the title, files and task list', async () => {
  const rows = [
    '{"half a line cut by the tail read',
    JSON.stringify({ type: 'custom-title', customTitle: 'Search', sessionId: 's' }),
    JSON.stringify({
      type: 'assistant',
      cwd: 'D:\\code\\shop',
      timestamp: '2026-12-05T10:00:00Z',
      message: {
        content: [
          { type: 'tool_use', name: 'Edit', input: { file_path: 'D:\\code\\shop\\a\\x.ts' } },
          { type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'do x', status: 'in_progress' }] } },
        ],
      },
    }),
  ]
  const parsed = parseTranscript(rows.join('\n'))
  expect(parsed.title).toBe('Search')
  expect(parsed.files[0]?.action).toBe('edit')
  expect(progressOf(parsed.plan, parsed.isTurnEnded).current).toBe('do x')
})

const turn = (stop: string, content: unknown[]) =>
  JSON.stringify({ type: 'assistant', message: { stop_reason: stop, content } })
const ask = JSON.stringify({ type: 'user', message: { content: 'next' } })
const plan = (items: [string, string][]) => ({
  type: 'tool_use',
  name: 'mcp__ccd_turn__update_plan',
  input: { items: items.map(([content, status]) => ({ content, status })) },
})

test('a new task list keeps the steps the old one finished, the last one checked off at the turn end', async () => {
  const parsed = parseTranscript(
    [
      turn('tool_use', [plan([['Fix login', 'completed'], ['Ship it', 'in_progress']])]),
      turn('end_turn', [{ type: 'text', text: 'Done.' }]),
      ask,
      turn('tool_use', [plan([['Add export', 'in_progress'], ['Test export', 'pending']])]),
    ].join('\n'),
  )

  expect(parsed.finished).toEqual(['Ship it', 'Fix login'])
  expect(parsed.plan.map(step => step.content)).toEqual(['Add export', 'Test export'])
})

test('TodoWrite resending the same list is not counted twice, and unfinished steps are not "done"', async () => {
  const todo = (todos: [string, string][]) => ({
    type: 'tool_use',
    name: 'TodoWrite',
    input: { todos: todos.map(([content, status]) => ({ content, status })) },
  })
  const parsed = parseTranscript(
    [
      turn('tool_use', [todo([['a', 'in_progress'], ['b', 'pending']])]),
      turn('tool_use', [todo([['a', 'completed'], ['b', 'in_progress']])]),
      turn('tool_use', [todo([['c', 'in_progress']])]),
    ].join('\n'),
  )

  expect(parsed.finished).toEqual(['a'])
})

test('the steps shown check off the last running step once the turn ended with nothing pending', async () => {
  const steps = stepsOf([{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }], true)

  expect(steps.map(step => step.status)).toEqual(['completed', 'completed'])
})

test('the queue is counted from the transcript: queued, taken in, removed, all taken', async () => {
  const q = (operation: string) => JSON.stringify({ type: 'queue-operation', operation })
  const count = (ops: string[]) => parseTranscript(ops.map(q).join('\n')).queued

  expect(count(['enqueue', 'enqueue', 'enqueue', 'dequeue'])).toBe(2)
  expect(count(['enqueue', 'remove'])).toBe(0)
  expect(count(['enqueue', 'enqueue', 'popAll', 'enqueue'])).toBe(1)
  // A tail read that starts after an enqueue never goes below zero.
  expect(count(['dequeue', 'enqueue'])).toBe(1)
})
