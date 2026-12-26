import { expect, test } from 'claude-code/testing'

import {
  STALE_MS,
  WAIT_STALE_MS,
  deriveState,
  fromTranscript,
  inGroup,
  parseStatus,
  settle,
  stateText,
} from '../hooks/live'
import type { LiveMessage, LiveStatus, PlanStep, WorkView } from '../types'

const LEFT: PlanStep[] = [
  { content: 'a', status: 'completed' },
  { content: 'b', status: 'pending' },
  { content: 'c', status: 'pending' },
]
const DONE: PlanStep[] = [{ content: 'a', status: 'completed' }]

const status = (over: Partial<LiveStatus> = {}): LiveStatus => ({
  v: 1,
  id: 'abc',
  appId: 'local_abc',
  role: 'sub',
  groups: ['g1'],
  startedTitles: [],
  title: 'billing-api',
  cwd: 'D:/code/shop',
  state: 'idle',
  why: null,
  steps: [],
  finished: [],
  files: [],
  agents: [],
  messages: [],
  context: null,
  tookMs: null,
  at: 1_000_000,
  ...over,
})

const received = (over: Partial<LiveMessage> = {}): LiveMessage => ({
  id: 'm',
  direction: 'received',
  peer: '',
  at: 1,
  ...over,
})

test('the state follows the app status, how the turn ended and the steps left', () => {
  const rows = [
    [{ status: 'busy', steps: LEFT }, 'working', null],
    [{ status: 'waiting', waitingFor: 'permission prompt', steps: [] }, 'waiting', 'approval'],
    [{ status: 'waiting', waitingFor: 'sandbox request', steps: [] }, 'waiting', 'approval'],
    [{ status: 'waiting', waitingFor: 'worker request', steps: [] }, 'waiting', 'approval'],
    [{ status: 'waiting', waitingFor: 'something new', steps: [] }, 'waiting', 'approval'],
    [{ status: 'waiting', steps: [] }, 'waiting', 'approval'],
    [{ status: 'waiting', waitingFor: 'input needed', steps: [] }, 'waiting', 'question'],
    [{ status: 'waiting', waitingFor: 'dialog open', steps: [] }, 'waiting', 'question'],
    [{ status: 'waiting', waitingFor: 'goal proposal', steps: [] }, 'waiting', 'question'],
    [{ status: 'idle', endReason: 'error', steps: DONE }, 'waiting', 'error'],
    [{ status: 'idle', endReason: 'refusal', steps: DONE }, 'waiting', 'error'],
    [{ status: 'idle', endReason: 'error', steps: LEFT }, 'waiting', 'error'],
    [{ status: 'idle', endReason: 'answer', steps: LEFT }, 'waiting', 'steps'],
    [{ status: 'idle', endReason: 'aborted', steps: LEFT }, 'idle', null],
    [{ status: 'idle', endReason: 'answer', steps: DONE }, 'idle', null],
    [{ status: 'idle', steps: [] }, 'idle', null],
    [{ status: 'idle', endReason: 'answer', steps: [{ content: 'a', status: 'in_progress' }] }, 'idle', null],
  ] as const
  for (const [now, state, why] of rows) {
    expect(deriveState({ ...now, steps: [...now.steps] })).toEqual({ state, why })
  }
})

test('the state text takes the first thing that applies', () => {
  const taken = received({ takenAt: 2 })
  const rows: [Partial<LiveStatus>, string][] = [
    [{ state: 'waiting', why: 'approval', messages: [received()] }, 'Needs your OK'],
    [{ state: 'waiting', why: 'question' }, 'Has a question'],
    [{ state: 'waiting', why: 'error' }, 'Stopped on an error'],
    [{ state: 'waiting', why: 'steps', steps: LEFT, messages: [received()] }, '2 steps left'],
    [{ state: 'waiting', why: 'steps', steps: LEFT.slice(0, 2) }, '1 step left'],
    [{ state: 'working', messages: [received(), taken] }, '1 queued'],
    [{ state: 'working', messages: [taken] }, 'Processing'],
    [{ state: 'working', messages: [received({ direction: 'sent' })] }, 'Working'],
    [{ state: 'working', tookMs: 14_000 }, 'Working'],
    [{ tookMs: 14_000 }, 'Took 14s'],
    [{ tookMs: 59_999 }, 'Took 59s'],
    [{ tookMs: 60_000 }, 'Took 1m'],
    [{ tookMs: 150_000 }, 'Took 2m'],
    [{ tookMs: 3_600_000 }, 'Took 1h'],
    [{ messages: [taken] }, 'Idle'],
  ]
  for (const [over, text] of rows) expect(stateText(status(over))).toBe(text)
})

test('a silent working session settles to idle, and nothing else changes', () => {
  const working = status({ state: 'working' })
  const stale = settle(working, working.at + STALE_MS + 1)
  expect([stale.state, stale.why]).toEqual(['idle', null])
  expect(settle(working, working.at + STALE_MS - 1)).toBe(working)
})

test('one that waits for an OK or an answer settles after 10 silent minutes, one whose turn is over never', () => {
  expect(WAIT_STALE_MS).toBe(10 * 60_000)
  for (const why of ['approval', 'question'] as const) {
    const waiting = status({ state: 'waiting', why })
    expect(settle(waiting, waiting.at + WAIT_STALE_MS - 1)).toBe(waiting)
    expect(settle(waiting, waiting.at + WAIT_STALE_MS)).toEqual({ ...waiting, state: 'idle', why: null })
  }
  for (const why of ['error', 'steps'] as const) {
    const over = status({ state: 'waiting', why, steps: LEFT })
    expect(settle(over, over.at + 100 * WAIT_STALE_MS)).toBe(over)
  }
})

test('a status record is read back only when every field has its type', () => {
  const full = status({
    state: 'waiting',
    why: 'steps',
    groups: ['g1'],
    startedTitles: ['x'],
    steps: LEFT,
    finished: ['z'],
    files: [{ path: 'a.ts', action: 'edit', at: 1 }],
    agents: [{ id: 'a1', title: 'look', status: 'running', done: 1, total: 2 }],
    messages: [received(), received({ takenAt: 2, direction: 'sent' })],
    context: { tokens: 10, window: 100, percent: 10 },
    tookMs: 5,
  })
  expect(parseStatus(JSON.stringify(full))).toEqual(full)
  expect(parseStatus(JSON.stringify(status()))).toEqual(status())

  for (const text of ['', '{"v":1', '[]', 'null', '{"v":2}']) expect(parseStatus(text)).toBe(null)
  const wrong: Record<string, unknown>[] = [
    { v: 2 },
    { id: 1 },
    { appId: null },
    { role: 'boss' },
    { groups: [1] },
    { startedTitles: 'x' },
    { title: undefined },
    { cwd: 3 },
    { state: 'busy' },
    { why: 'tired' },
    { steps: 'x' },
    { steps: [{ content: 'a', status: 'doing' }] },
    { finished: [null] },
    { files: [{ path: 'a', action: 'edit' }] },
    { agents: [{ id: 'a', title: 't', status: 's', done: '1', total: 1 }] },
    { messages: [{ id: 'm', direction: 'lost', peer: '', at: 1 }] },
    { messages: [{ id: 'm', direction: 'sent', peer: '', at: 1, takenAt: 'x' }] },
    { context: { tokens: 1, window: 2 } },
    { tookMs: '1' },
    { at: null },
  ]
  for (const over of wrong) expect(parseStatus(JSON.stringify({ ...status(), ...over }))).toBe(null)
})

test('a record may say which group its session was started into, or leave it out', () => {
  for (const startedIn of ['local_abc', null]) {
    expect(parseStatus(JSON.stringify(status({ startedIn })))).toEqual(status({ startedIn }))
  }
  expect(parseStatus(JSON.stringify(status()))?.startedIn).toBe(undefined)
  expect(parseStatus(JSON.stringify({ ...status(), startedIn: 1 }))).toBe(null)
})

test('a group is a shared folder, or a title the master started', () => {
  const me = (over: Partial<Parameters<typeof inGroup>[0]>) => ({
    role: 'sub' as const,
    groups: [],
    startedTitles: [],
    title: 'mine',
    ...over,
  })
  const other = status({ groups: ['g1'], title: 'theirs' })
  expect(inGroup(me({ groups: ['g0', 'g1'] }), other)).toBe(true)
  expect(inGroup(me({ role: 'master', startedTitles: ['theirs'] }), other)).toBe(true)
  const master = status({ role: 'master', groups: [], startedTitles: ['mine'] })
  expect(inGroup(me({}), master)).toBe(true)
  expect(inGroup(me({ startedTitles: ['theirs'] }), other)).toBe(false)
  expect(inGroup(me({}), status({ groups: [], startedTitles: ['mine'] }))).toBe(false)
  expect(inGroup(me({ role: 'none' }), master)).toBe(false)
})

test('a transcript view stands in for a missing status record', () => {
  const view = (over: Partial<WorkView>): WorkView => ({
    id: 'abc',
    kind: 'session',
    role: 'sub',
    title: 'billing-api',
    cwd: 'D:/code/shop',
    status: 'working',
    isActive: true,
    done: 1,
    total: 3,
    percent: 1 / 3,
    current: 'b',
    steps: LEFT,
    finished: ['z'],
    folders: ['.'],
    files: [{ path: 'a.ts', action: 'edit', at: 1 }],
    queued: 2,
    ...over,
  })

  const active = fromTranscript(view({}), 'local_abc')
  expect([active.state, active.why]).toEqual(['working', null])
  expect([active.id, active.appId, active.title, active.role]).toEqual(['abc', 'local_abc', 'billing-api', 'sub'])
  expect(active.context).toBe(null)
  expect([active.groups, active.startedTitles, active.agents]).toEqual([[], [], []])
  expect(active.messages.map(one => [one.direction, one.peer, one.takenAt])).toEqual([
    ['received', '', undefined],
    ['received', '', undefined],
  ])
  expect(new Set(active.messages.map(one => one.id)).size).toBe(2)
  expect(fromTranscript(view({}), 'local_abc')).toEqual(active)
  expect(parseStatus(JSON.stringify(active))).toEqual(active)

  const ended = fromTranscript(view({ isActive: false, status: 'turn ended 5m ago' }), '')
  expect([ended.state, ended.why]).toEqual(['waiting', 'steps'])
  const noList = view({ isActive: false, status: 'turn ended 5m ago', steps: [], percent: null })
  expect(fromTranscript(noList, '').state).toBe('idle')
  expect(fromTranscript(view({ isActive: false, status: 'quiet 2h' }), '').state).toBe('idle')
})
