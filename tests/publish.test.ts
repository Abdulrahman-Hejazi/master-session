import type { EngineInterface } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { parseStatus } from '../hooks/live'
import { liveFileName, publishAgain, startPublishing } from '../hooks/publish'
import {
  T0,
  HOUR,
  PROJECT,
  RECORDS,
  LIVE,
  REGISTRY,
  GROUP,
  APP,
  PEER,
  MASTER_FILE,
  row,
  prompt,
  says,
  ends,
  notes,
  BRIEF,
  starts,
  record,
  status,
  world,
  fakeDisk,
  SUB,
  type Engine,
  type On,
} from './world'

type World = ReturnType<typeof world>

const state = ($: Engine, status: 'busy' | 'waiting' | 'idle', waitingFor?: 'permission prompt' | 'input needed') =>
  $.session.state({ status, ...(waitingFor ? { waitingFor } : {}) })
const startTurn = async ($: Engine, text = 'Go on') => {
  await state($, 'busy')
  await $.turn.start({ text, turnId: 't1' })
}
const endTurn = async ($: Engine, reason: 'answer' | 'aborted' | 'error' = 'answer') => {
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: reason === 'aborted', turnId: 't1', reason })
  await state($, 'idle')
}
/** Its record of messages without its own reports, which go out as its turns end. */
const receivedIn = (at: World) => at.last().messages.filter(one => one.direction === 'received')
const liveFiles = (at: World) => [...at.disk.keys()].filter(path => path.startsWith(LIVE))
const call = ($: Engine, tool: string, args: Record<string, unknown> = {}) =>
  $.tool.call({ tool, ...args } as Parameters<typeof $.tool.call>[0])
const receive = ($: Engine, text: string) => $.session.receive({ origin: { kind: 'peer' }, text })
const envelope = (from: string, text: string) =>
  `<cross-session-message from="${from}" from-name="search">\n${text}\n</cross-session-message>`
/** The row that takes a message into a running turn (`delivery`), or starts one with it (`prompt`). */
const append = ($: Engine, door: 'delivery' | 'prompt', text: string, over: Record<string, unknown> = {}) =>
  $.session.append({
    door,
    origin: door === 'prompt' ? { kind: 'peer' } : { kind: 'engine' },
    uuid: 'row-1',
    message:
      door === 'prompt'
        ? { type: 'user', role: 'user', isMeta: true, content: [{ type: 'text', text }] }
        : { type: 'attachment', name: 'queued_command', role: 'user', content: [{ type: 'text', text }] },
    ...over,
  } as Parameters<typeof $.session.append>[0])

/** Starts the session and its first turn, and lets the first writes land. */
async function open($: Engine, at: World, text = 'Go on') {
  await $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
  await at.clock.settle()
  await startTurn($, text)
  await at.clock.advance(1_000)
}

test('the file is named after the app session, or the conversation when there is none', () => {
  expect(liveFileName({ appId: APP, id: 'c1' })).toBe(`${APP}.json`)
  expect(liveFileName({ appId: '', id: 'c1' })).toBe('c1.json')
})

test('a turn start writes working and its end idle, without a time when no message was handled', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)

  expect(at.writes[0]?.path).toBe(`${LIVE}/${APP}.json`)
  expect(at.last()).toMatchObject({
    id: 'conversation-1',
    appId: APP,
    role: 'sub',
    groups: [GROUP],
    title: 'billing-api',
    cwd: 'D:/code/shop',
    state: 'working',
    why: null,
  })

  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'idle', why: null, tookMs: null })
  expect(parseStatus(at.writes[at.writes.length - 1]?.text ?? '')).toEqual(at.last())
})

test('a message that starts a turn is queued, taken in, and timed to the end of that turn', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await at.clock.advance(5_000)

  const text = envelope(PEER, 'Is the port free?')
  await receive($, text)
  await at.clock.advance(1_000)
  const [queued] = receivedIn(at)
  expect(queued).toMatchObject({ direction: 'received', peer: PEER, at: T0 + 6_000 })
  expect(queued?.takenAt).toBe(undefined)

  await append($, 'prompt', `Another Claude session sent a message:\n${text}`)
  await startTurn($, `Another Claude session sent a message:\n${text}`)
  await at.clock.advance(14_000)
  expect(receivedIn(at)).toMatchObject([{ at: T0 + 6_000, takenAt: T0 + 7_000 }])

  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'idle', tookMs: 14_000 })

  // The next turn handles none, so its end clears the time.
  await startTurn($)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last().tookMs).toBe(null)
})

test('a turn that starts with a message takes it in even when its row was not seen', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await receive($, envelope(PEER, 'one'))
  await startTurn($, envelope(PEER, 'one'))
  await at.clock.advance(3_000)
  await endTurn($)
  await at.clock.advance(1_000)

  expect(receivedIn(at)).toMatchObject([{ takenAt: T0 + 1_000 }])
  expect(at.last().tookMs).toBe(3_000)
})

test('messages arriving mid-turn are taken in oldest first, one per delivery', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await receive($, envelope(PEER, 'one'))
  await at.clock.advance(1_000)
  await receive($, envelope('uds:/tmp/a.sock', 'two'))
  await at.clock.advance(1_000)

  // Neither a task's notification nor a subagent's delivery takes one.
  await append($, 'delivery', '<task-notification>done</task-notification>')
  await append($, 'delivery', envelope(PEER, 'one'), { agentId: 'a1' })
  await at.clock.advance(1_000)
  expect(at.last().messages.map(one => one.takenAt)).toEqual([undefined, undefined])

  await append($, 'delivery', envelope(PEER, 'one'))
  await at.clock.advance(1_000)
  expect(at.last().messages.map(one => [one.peer, one.takenAt])).toEqual([
    [PEER, T0 + 4_000],
    ['', undefined],
  ])
})

test('one row can carry several messages', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await receive($, envelope(PEER, 'one'))
  await receive($, envelope(PEER, 'two'))
  await append($, 'prompt', `${envelope(PEER, 'one')}\n${envelope(PEER, 'two')}`)
  await at.clock.advance(1_000)

  expect(receivedIn(at).filter(one => one.takenAt === undefined)).toEqual([])
})

test('a message still marked queued when the session rests after a later turn was taken in', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await receive($, envelope(PEER, 'one'))
  await at.clock.advance(1_000)
  await startTurn($, 'something else')
  await at.clock.advance(1_000)
  await receive($, envelope(PEER, 'two'))
  await endTurn($)
  await at.clock.advance(1_000)

  // The second came during the turn: it may still be waiting for the next one.
  expect(receivedIn(at).map(one => one.takenAt !== undefined)).toEqual([true, false])
})

test("the person's own remote prompts and a subagent's reports are not messages between sessions", async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await $.session.receive({ origin: { kind: 'bridge' }, text: 'from my phone' })
  await $.session.receive({ origin: { kind: 'peer' }, text: envelope(PEER, 'x'), agentId: 'a1' })
  await receive($, '<agent-message from="a1b2c3">\ndone\n</agent-message>')
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(1_000)

  expect(at.last().files).toHaveLength(1)
  expect(at.last().messages).toEqual([])
})

test('ten tool calls in a second give at most two writes, the last with the last state', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(5_000)
  const before = at.writes.length
  for (let i = 1; i <= 10; i += 1) {
    await call($, 'Read', { file_path: `D:/code/shop/src/${i}.ts` })
    await at.clock.advance(90)
  }
  await at.clock.advance(1_000)

  expect(at.writes.length - before).toBeLessThanOrEqual(2)
  expect(at.last().files[0]).toMatchObject({ path: 'src/10.ts', action: 'read' })
  const times = at.writes.map(one => one.at)
  expect(times.every((time, i) => i === 0 || time - (times[i - 1] ?? 0) >= 1_000)).toBe(true)
})

test('a session that needs the person writes why', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await state($, 'waiting', 'permission prompt')
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'approval' })

  await state($, 'busy')
  await endTurn($, 'error')
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'error' })

  // A new turn, and its interruption by the person, leave no reason behind.
  await startTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'working', why: null })
  await endTurn($, 'aborted')
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'idle', why: null })
})

test("a subagent's end does not end the session's turn", async ($, on) => {
  const at = world(on, { files: SUB })
  at.agents = [
    { id: 'a1', description: 'Review the diff', type: 'Explore', status: 'running', cwd: 'D:/code/shop', label: '', startTime: T0 },
  ]
  await open($, at)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'error', agentId: 'a1' })
  await call($, 'TodoWrite', {
    todos: [{ content: 'Read it', status: 'completed' }, { content: 'Say so', status: 'pending' }],
    agentId: 'a1',
  })
  await at.clock.advance(1_000)

  expect(at.last()).toMatchObject({ state: 'working', why: null, steps: [], files: [] })
  expect(at.last().agents).toEqual([{ id: 'a1', title: 'Review the diff', status: 'running', done: 1, total: 2 }])
})

test('sent messages are recorded once delivered, and no text is ever written', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await $.session.send({ to: PEER, text: 'SECRET-1', origin: { kind: 'model' } })
  await $.session.send({ to: 'search', text: 'SECRET-2', origin: { kind: 'model' } })
  await call($, 'mcp__ccd_session_mgmt__send_message', { session_id: GROUP, message: 'SECRET-3' })
  at.isDelivered = false
  await $.session.send({ to: PEER, text: 'SECRET-4', origin: { kind: 'model' } })
  at.toolResult = { result: 'no such session', text: 'no such session', isError: true }
  await call($, 'mcp__ccd_session_mgmt__send_message', { session_id: PEER, message: 'SECRET-5' })
  await receive($, envelope(PEER, 'SECRET-6'))
  await at.clock.advance(1_000)

  const { messages } = at.last()
  expect(messages.map(one => [one.direction, one.peer])).toEqual([
    ['sent', PEER],
    ['sent', ''],
    ['sent', GROUP],
    ['received', PEER],
  ])
  expect(new Set(messages.map(one => one.id)).size).toBe(4)
  expect(at.writes.some(one => one.text.includes('SECRET'))).toBe(false)
})

test('the task given to a session it starts is a message to it', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  at.toolResult = {
    result: [{ type: 'text', text: `Started session "x" (session_id: ${PEER}, name: x). It runs on its own.` }],
    text: `Started session "x" (session_id: ${PEER}, name: x). It runs on its own.`,
  }
  await call($, 'mcp__ccd_session__start_session', { title: 'x', prompt: 'SECRET' })
  // A card the person has yet to press started nothing.
  at.toolResult = { result: 'Proposed "y" (task_id: task_1).', text: 'Proposed "y" (task_id: task_1).' }
  await call($, 'mcp__ccd_session__start_session', { title: 'y', prompt: 'SECRET' })
  await at.clock.advance(1_000)
  expect(at.last().messages.map(one => [one.direction, one.peer])).toEqual([['sent', PEER]])
  expect(at.writes.some(one => one.text.includes('SECRET'))).toBe(false)
})

test('the end of its turn is a report to the session that started it', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last().messages.map(one => [one.direction, one.peer])).toEqual([['sent', GROUP]])

  // One that was stopped reports nothing.
  await startTurn($)
  await endTurn($, 'aborted')
  await at.clock.advance(1_000)
  expect(at.last().messages).toHaveLength(1)
})

test("a sender is read from the message's envelope, never from its text", async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await receive($, `See from="${GROUP}" for the details`)
  await at.clock.advance(1_000)
  expect(at.last().messages.map(one => one.peer)).toEqual([''])
})

test('messages older than five minutes are dropped, unless still queued', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await $.session.send({ to: PEER, text: 'x', origin: { kind: 'model' } })
  await receive($, envelope(PEER, 'x'))
  await at.clock.advance(5 * 60_000 + 1)
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(1_000)
  expect(at.last().messages.map(one => one.direction)).toEqual(['received'])

  // Taken in at last, it stays for the time it is being handled.
  await append($, 'delivery', envelope(PEER, 'x'))
  await at.clock.advance(1_000)
  expect(at.last().messages).toHaveLength(1)
})

test('a session outside any group writes nothing', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Fix the bug') } })
  await open($, at)
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await endTurn($)
  await at.clock.advance(120_000)

  expect(at.writes).toEqual([])
})

test('with the pane turned off nothing is written, and the file already there stays', async ($, on) => {
  const at = world(on, { pane: false, files: SUB })
  at.put(`${LIVE}/${APP}.json`, JSON.stringify(status({ appId: APP, at: T0 })))
  await open($, at)
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(120_000)

  expect(at.writes).toEqual([])
  expect(at.disk.has(`${LIVE}/${APP}.json`)).toBe(true)
})

test('once the pane is on again, a session writes at its next event though nothing changed', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await at.clock.advance(10_000)
  const before = at.writes.length
  await state($, 'idle')
  await at.clock.advance(1_000)
  expect(at.writes).toHaveLength(before)

  // Another session turns the pane off, and later on.
  at.store.pane = false
  await at.clock.advance(60_000)
  Object.assign(at.store, { pane: true, paneOnAt: at.clock.now() })
  await at.clock.advance(10_000)
  expect(at.writes).toHaveLength(before)
  await state($, 'idle')
  await at.clock.advance(1_000)
  expect(at.writes).toHaveLength(before + 1)
  await state($, 'idle')
  await at.clock.advance(1_000)
  expect(at.writes).toHaveLength(before + 1)
})

test('what happens just after the pane was turned on elsewhere is not lost', async ($, on) => {
  const at = world(on, { pane: false, files: SUB })
  await open($, at)
  await state($, 'busy')
  await at.clock.advance(1_000)
  Object.assign(at.store, { pane: true, paneOnAt: at.clock.now() })
  await state($, 'waiting', 'permission prompt')
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'approval' })
})

test('the pane turned off and on again within seconds does not hide a session that waits', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await state($, 'waiting', 'permission prompt')
  await at.clock.advance(1_000)
  const before = at.writes.length
  await at.clock.advance(1_000)
  const paneOnAt = at.clock.now()
  at.store.paneOnAt = paneOnAt
  await at.clock.advance(1_000)
  await state($, 'waiting', 'permission prompt')
  await at.clock.advance(1_000)
  expect(at.writes).toHaveLength(before + 1)
  expect(at.last()).toMatchObject({ why: 'approval' })
  expect(at.last().at).toBeGreaterThanOrEqual(paneOnAt)
})

for (const pane of [true, false]) {
  test(`a status put together while the pane is turned on counts, with the pane ${pane ? 'on' : 'off'} before`, async ($, on) => {
    const at = world(on, { files: SUB })
    await open($, at)
    await at.clock.advance(10_000)
    at.store.pane = pane
    await at.clock.advance(10_000)
    let paneOnAt = 0
    at.whenAgentsAsked = async () => {
      if (paneOnAt > 0) return
      paneOnAt = at.clock.now() + 5
      await at.clock.sleep(5)
      Object.assign(at.store, { pane: true, paneOnAt })
    }
    await state($, 'waiting', 'permission prompt')
    await at.clock.advance(20_000)
    expect(paneOnAt).toBeGreaterThan(0)
    expect(at.last()).toMatchObject({ why: 'approval' })
    expect(at.last().at).toBeGreaterThanOrEqual(paneOnAt)
  })
}

test('a working session writes again after a minute without events; a resting one does not', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  const before = at.writes.length
  const { at: _, ...was } = at.last()
  await at.clock.advance(59_000)
  expect(at.writes).toHaveLength(before + 1)
  const { at: refreshedAt, ...is } = at.last()
  expect(is).toEqual(was)
  expect(refreshedAt).toBe(at.writes[before]?.at)
  await at.clock.advance(60_000)
  expect(at.writes).toHaveLength(before + 2)

  await endTurn($)
  await at.clock.advance(1_000)
  const rested = at.writes.length
  await at.clock.advance(10 * 60_000)
  expect(at.writes).toHaveLength(rested)
})

for (const [waitingFor, why] of [['permission prompt', 'approval'], ['input needed', 'question']] as const) {
  test(`a session that waits for the ${why} writes again every minute, until the waiting ends`, async ($, on) => {
    const at = world(on, { files: SUB })
    await open($, at)
    await state($, 'waiting', waitingFor)
    await at.clock.advance(1_000)
    const before = at.writes.length
    await at.clock.advance(3 * 60_000)
    expect(at.writes).toHaveLength(before + 3)
    expect(at.last()).toMatchObject({ state: 'waiting', why })
    expect(at.clock.now() - at.last().at).toBeLessThanOrEqual(60_000)

    await endTurn($)
    await at.clock.advance(1_000)
    expect(at.last().state).toBe('idle')
    const { length } = at.writes
    await at.clock.advance(3 * 60_000)
    expect(at.writes).toHaveLength(length)
  })
}

test('a session that waits shows it again within a minute of the pane turned off and on', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await state($, 'waiting', 'permission prompt')
  await at.clock.advance(1_000)
  const { length } = at.writes
  at.store.pane = false
  await at.clock.advance(5 * 60_000 + 30_000)
  expect(at.writes).toHaveLength(length)

  const paneOnAt = at.clock.now()
  Object.assign(at.store, { pane: true, paneOnAt })
  await at.clock.advance(60_000)
  expect(at.writes).toHaveLength(length + 1)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'approval' })
  expect(at.last().at).toBeGreaterThanOrEqual(paneOnAt)
})

test('a session whose turn is over writes no more, though an error or steps left make it wait', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await call($, 'TodoWrite', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Ship', status: 'pending' }] })
  for (const [reason, why] of [['error', 'error'], ['answer', 'steps']] as const) {
    await startTurn($)
    await endTurn($, reason)
    await at.clock.advance(1_000)
    expect(at.last()).toMatchObject({ state: 'waiting', why })
    const { length } = at.writes
    await at.clock.advance(3 * 60_000)
    expect(at.writes).toHaveLength(length)
  }
})

test('an event that changes nothing writes nothing', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  const before = at.writes.length
  await state($, 'busy')
  await $.turn.start({ text: '', turnId: 't2', agentId: 'a1' })
  await at.clock.advance(5_000)

  expect(at.writes).toHaveLength(before)
})

test('the role is found once the first prompt is on disk', async ($, on) => {
  const { [`${PROJECT}/conversation-1.jsonl`]: brief = '', ...others } = SUB
  const at = world(on, { files: others })
  await $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
  await at.clock.settle()
  await startTurn($)
  await at.clock.advance(1_000)
  expect(at.writes).toEqual([])

  // The transcript came to disk a moment after the turn began.
  at.put(`${PROJECT}/conversation-1.jsonl`, brief)
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'sub', groups: [GROUP], state: 'working' })
})

test('after a /clear the session stays in its group under its new conversation', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await call($, 'TodoWrite', { todos: [{ content: 'Fix the rounding', status: 'completed' }, { content: 'Ship', status: 'pending' }] })
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'steps' })

  at.session.id = 'conversation-2'
  await $.classic.SessionStart({ source: 'clear' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({
    id: 'conversation-2',
    appId: APP,
    role: 'sub',
    state: 'idle',
    steps: [],
    finished: ['Fix the rounding'],
  })

  at.put(`${PROJECT}/conversation-2.jsonl`, prompt('Next'))
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1', 'conversation-2'], 'billing-api'))
  await startTurn($)
  await at.clock.advance(1_000)
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ id: 'conversation-2', role: 'sub', groups: [GROUP], state: 'working' })
  expect([...at.disk.keys()].filter(path => path.startsWith(LIVE))).toEqual([`${LIVE}/${APP}.json`])
})

/** A sub-session with a finished step, its file written. */
async function openWithStep($: Engine, at: World) {
  await open($, at)
  await call($, 'TodoWrite', { todos: [{ content: 'Fix the rounding', status: 'completed' }] })
  await endTurn($)
  await at.clock.advance(1_000)
  expect(liveFiles(at)).toEqual([`${LIVE}/${APP}.json`])
}

test('resuming a conversation of no group leaves the group, and its file goes', async ($, on) => {
  const at = world(on, { files: { ...SUB, [`${PROJECT}/conversation-9.jsonl`]: prompt('Something else') } })
  await openWithStep($, at)

  at.session.id = 'conversation-9'
  await $.classic.SessionStart({ source: 'resume' })
  await at.clock.advance(1_000)
  expect(liveFiles(at)).toEqual([])
  const { length } = at.writes
  for (let turn = 0; turn < 3; turn += 1) {
    await startTurn($)
    await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
    await at.clock.advance(2_000)
    await endTurn($)
    await at.clock.advance(2_000)
  }
  expect(at.writes).toHaveLength(length)
  expect(liveFiles(at)).toEqual([])
})

for (const source of ['resume', 'fork'] as const) {
  test(`a conversation reached by a ${source} publishes as itself, with nothing of the one before`, async ($, on) => {
    const at = world(on, { files: { ...SUB, [`${PROJECT}/conversation-9.jsonl`]: BRIEF } })
    await openWithStep($, at)

    at.session.id = 'conversation-9'
    await $.classic.SessionStart({ source })
    await at.clock.advance(1_000)
    expect(at.last()).toMatchObject({ id: 'conversation-9', appId: '', role: 'sub', groups: [GROUP], finished: [] })
    expect(at.last().title).not.toBe('billing-api')
    expect(liveFiles(at)).toEqual([`${LIVE}/conversation-9.json`])
  })
}

test('a turn that begins before its resume is announced takes nothing over either', async ($, on) => {
  const at = world(on, { files: { ...SUB, [`${PROJECT}/conversation-9.jsonl`]: prompt('Something else') } })
  await openWithStep($, at)

  at.session.id = 'conversation-9'
  await startTurn($)
  await at.clock.advance(1_000)
  await $.classic.SessionStart({ source: 'resume' })
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await endTurn($)
  await at.clock.advance(5_000)
  expect(liveFiles(at)).toEqual([])
})

test('a turn that begins before its /clear is announced stays in the group once it is', async ($, on) => {
  const at = world(on, { files: SUB })
  await openWithStep($, at)

  at.session.id = 'conversation-2'
  await startTurn($)
  await at.clock.advance(1_000)
  await $.classic.SessionStart({ source: 'clear' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({
    id: 'conversation-2',
    appId: APP,
    role: 'sub',
    state: 'working',
    finished: ['Fix the rounding'],
  })
  expect(liveFiles(at)).toEqual([`${LIVE}/${APP}.json`])
})

test('a role check under way when another conversation is resumed does not bring the old role back', async ($, on) => {
  const at = world(on, { files: { ...SUB, [`${PROJECT}/conversation-9.jsonl`]: prompt('Something else') } })
  await openWithStep($, at)

  at.listTakesMs = 100
  await call($, 'mcp__ccd_session__start_session', { title: 'x', prompt: 'Go' })
  await at.clock.advance(50)
  at.session.id = 'conversation-9'
  await $.classic.SessionStart({ source: 'resume' })
  await at.clock.advance(5_000)
  expect(liveFiles(at)).toEqual([])
  await startTurn($)
  await endTurn($)
  await at.clock.advance(5_000)
  expect(liveFiles(at)).toEqual([])
})

test('in a terminal a registered master that clears leaves its group, and no file behind', async ($, on) => {
  const at = world(on, {
    files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'), [REGISTRY]: 'conversation-1\t2026-12-05\n' },
  })
  await open($, at)
  await at.clock.advance(1_000)
  expect(at.disk.has(`${LIVE}/conversation-1.json`)).toBe(true)

  at.session.id = 'conversation-2'
  await $.classic.SessionStart({ source: 'clear' })
  at.put(`${PROJECT}/conversation-2.jsonl`, prompt('Something else'))
  await startTurn($)
  await endTurn($)
  await at.clock.advance(5_000)
  expect([...at.disk.keys()].filter(path => path.startsWith(LIVE))).toEqual([])
})

test('registering as the master starts the file, and off deletes it', async ($, on) => {
  const at = world(on, {
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
    },
  })
  await open($, at)
  expect(at.writes).toEqual([])

  await call($, 'Bash', { command: 'echo master-session-register' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', title: 'platform', groups: [APP] })

  await $.command.run({ command: 'master-session:master-session', args: 'off' } as Parameters<typeof $.command.run>[0])
  await at.clock.advance(1_000)
  expect(at.disk.get(REGISTRY)?.text).toBe('')
  expect(at.disk.has(`${LIVE}/${APP}.json`)).toBe(false)

  const { length } = at.writes
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(120_000)
  expect(at.writes).toHaveLength(length)
})

test('starting a sub-session makes this session a master, with the title it gave', async ($, on) => {
  const own = `${PROJECT}/conversation-1.jsonl`
  const at = world(on, {
    files: { [own]: prompt('Split the work'), [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform') },
  })
  await open($, at)
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(1_000)
  expect(at.writes).toEqual([])

  at.put(own, prompt('Split the work') + starts(APP))
  await call($, 'mcp__ccd_session__start_session', { title: 'billing-api', prompt: 'Go' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', startedTitles: ['billing-api'], groups: [APP] })
})

test('a session writes which group it was started into, also once it starts others and after a /clear', async ($, on) => {
  const own = `${PROJECT}/conversation-1.jsonl`
  const at = world(on, { files: SUB })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'sub', startedIn: GROUP })

  at.put(own, BRIEF + starts(APP))
  await call($, 'mcp__ccd_session__start_session', { title: 'billing-api', prompt: 'Go' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', startedIn: GROUP })

  // Registered in a new conversation, which the app does not list yet.
  at.session.id = 'conversation-2'
  at.put(REGISTRY, 'conversation-2\n')
  at.put(`${PROJECT}/conversation-2.jsonl`, prompt('Next'))
  await $.classic.SessionStart({ source: 'clear' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ id: 'conversation-2', appId: APP, role: 'master', startedIn: GROUP })
})

/** A session in its second conversation, where it started a helper; the first, a day older, began with `first`. */
const cleared = (first: string | null, second = 'Next') => ({
  ...(first === null ? {} : { [`${PROJECT}/conversation-0.jsonl`]: first }),
  [`${PROJECT}/conversation-1.jsonl`]: prompt(second) + starts(APP),
  [`${RECORDS}/${APP}.json`]: record(['conversation-0', 'conversation-1'], 'web-app'),
})

test('after a reload a session still knows the brief of its first conversation, over a day old', async ($, on) => {
  const { [`${PROJECT}/conversation-0.jsonl`]: first = '', ...rest } = cleared(BRIEF)
  const at = world(on, { files: rest })
  at.disk.set(`${PROJECT}/conversation-0.jsonl`, { text: first, mtimeMs: at.clock.now() - 25 * HOUR })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ id: 'conversation-1', role: 'master', startedIn: GROUP })

  for (let n = 0; n < 2; n += 1) {
    await $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
    await at.clock.advance(1_000)
  }
  expect(at.fsCalls.filter(call => call === `read ${PROJECT}/conversation-0.jsonl`)).toHaveLength(1)

  // What was known stays when that conversation goes.
  at.disk.delete(`${PROJECT}/conversation-0.jsonl`)
  await call($, 'mcp__ccd_session__start_session', { title: 'other', prompt: 'Go' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', startedIn: GROUP })
})

test('a session whose first conversation is gone leaves out who started it', async ($, on) => {
  const at = world(on, { files: cleared(null) })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ id: 'conversation-1', role: 'master' })
  expect('startedIn' in at.last()).toBe(false)
})

test('a report that opens a later conversation is not a brief', async ($, on) => {
  const report = `<cross-session-message from="${PEER}" from-name="web-app">\nDone\n</cross-session-message>`
  const at = world(on, { files: cleared(prompt('Coordinate'), report) })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', startedIn: null, groups: [APP] })

  // Nor while the app does not list that conversation yet.
  at.session.id = 'conversation-2'
  at.put(REGISTRY, 'conversation-2\n')
  at.put(`${PROJECT}/conversation-2.jsonl`, prompt(report))
  await $.classic.SessionStart({ source: 'clear' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ id: 'conversation-2', role: 'master', startedIn: null })
})

test('a session the app does not list leaves out who started it, unless its own prompt says', async ($, on) => {
  const own = `${PROJECT}/conversation-1.jsonl`
  const at = world(on, { files: { [own]: prompt('Coordinate'), [REGISTRY]: 'conversation-1\n' } })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master' })
  expect('startedIn' in at.last()).toBe(false)

  at.put(own, BRIEF + starts(GROUP))
  await call($, 'mcp__ccd_session__start_session', { title: 'billing-api', prompt: 'Go' })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', startedIn: GROUP })
})

test('a session nobody started says so', async ($, on) => {
  const at = world(on, { files: { [MASTER_FILE]: starts(GROUP), [`${RECORDS}/${GROUP}.json`]: record(['master-conversation'], 'platform') } })
  at.session.id = 'master-conversation'
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ role: 'master', startedIn: null })
})

test('a sub-session looks for its master every 30 s until it has one', async ($, on) => {
  const { [MASTER_FILE]: master = '', ...others } = SUB
  const at = world(on, { files: others })
  await open($, at)
  await endTurn($)
  await at.clock.advance(1_000)

  // What the check found last shows in the title, which it reads as well.
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1'], 'billing-api v2'))
  await at.clock.advance(31_000)
  expect(at.last().title).toBe('billing-api v2')

  at.put(MASTER_FILE, master)
  await at.clock.advance(31_000)
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1'], 'billing-api version 3'))
  await at.clock.advance(120_000)
  expect(at.last().title).toBe('billing-api v2')
})

test('at load the session shows what its transcript and Claude Code say of it', async ($, on) => {
  const todo = (first: string, second: string) => ({
    todos: [{ content: 'Read the plan', status: first }, { content: 'Fix the rounding', status: second }],
  })
  const at = world(on, {
    files: {
      ...SUB,
      [`${PROJECT}/conversation-1.jsonl`]:
        BRIEF +
        says('TodoWrite', { todos: [{ content: 'Set up', status: 'completed' }] }) +
        says('TodoWrite', todo('completed', 'pending')) +
        says('Edit', { file_path: 'D:/code/shop/src/a.ts' }) +
        ends,
    },
  })
  await $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
  await at.clock.advance(1_000)

  expect(at.last()).toMatchObject({
    title: 'billing-api',
    state: 'waiting',
    why: 'steps',
    steps: todo('completed', 'pending').todos,
    finished: ['Set up'],
    files: [{ path: 'src/a.ts', action: 'edit' }],
  })
})

test('a session that is busy at load shows as working', async ($, on) => {
  const at = world(on, { files: SUB })
  at.session.state = { status: 'busy' }
  await $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
  await at.clock.advance(1_000)

  expect(at.last().state).toBe('working')
})

test('the task list is followed call by call, and the context use from its measurements', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await call($, 'mcp__ccd_session__update_plan', {
    items: [{ content: 'Read', status: 'in_progress' }, { content: 'Write', status: 'pending' }],
  })
  await call($, 'mcp__ccd_session__update_plan', { advance: true })
  await $.session.measure({
    context: { tokens: 50_000, window: 200_000, percent: 25 },
    rateLimits: [],
    changed: ['context'],
  })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({
    steps: [{ content: 'Read', status: 'completed' }, { content: 'Write', status: 'in_progress' }],
    context: { tokens: 50_000, window: 200_000, percent: 25 },
  })

  // The app checks the last running step off when the turn ends.
  await endTurn($)
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'idle', context: null })
  expect(at.last().steps.map(step => step.status)).toEqual(['completed', 'completed'])
})

test('a call the guard denies does not count', async ($, on) => {
  const at = world(on, { files: { ...SUB, [REGISTRY]: 'conversation-1\t2026-12-05\n' } })
  await open($, at)
  await at.clock.advance(1_000)
  const ran = await call($, 'Edit', { file_path: 'D:/code/shop/a.ts', old_string: 'a', new_string: 'b' })
  await at.clock.advance(1_000)

  expect(ran.deny).toBeDefined()
  expect(at.last()).toMatchObject({ role: 'master', files: [] })
})

test('a failing write never fails the call it came from, and the next change tries again', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  const before = at.writes.length
  at.isDiskBroken = true
  const ran = await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(2_000)
  expect(ran.result).toBe('ok')
  expect(at.writes).toHaveLength(before)

  at.isDiskBroken = false
  await state($, 'busy')
  await at.clock.advance(1_000)
  expect(at.last().files).toMatchObject([{ path: 'a.ts' }])
})

test('a write that failed is tried again without any event, less and less often, until it lands', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  at.isDiskBroken = true
  at.tries.length = 0
  // A turn that is over gives no sign of life of its own: every try is a retry.
  await endTurn($, 'error')
  await state($, 'idle')
  await at.clock.advance(10 * 60_000)
  expect(at.last().state).toBe('working')

  const gaps = at.tries.slice(1).map((time, i) => time - (at.tries[i] ?? 0))
  expect(gaps.length).toBeGreaterThan(5)
  expect(gaps).toEqual([...gaps].sort((a, b) => a - b))
  expect(gaps[0]).toBeGreaterThanOrEqual(1_000)
  expect(gaps[0]).toBeLessThanOrEqual(5_000)
  expect(gaps[gaps.length - 1]).toBe(60_000)

  at.isDiskBroken = false
  await at.clock.advance(60_000)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'error' })
  const { length } = at.tries
  await at.clock.advance(3 * 60_000)
  expect(at.tries).toHaveLength(length)
})

test('a newer write takes the place of the one to be tried again', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  at.isDiskBroken = true
  await state($, 'waiting', 'permission prompt')
  await at.clock.settle()
  at.isDiskBroken = false
  await state($, 'waiting', 'input needed')
  await at.clock.advance(1_000)
  expect(at.last()).toMatchObject({ state: 'waiting', why: 'question' })
  // From here on only the sign of life of a session that waits, once a minute.
  const { length } = at.tries
  await at.clock.advance(10 * 60_000)
  expect(at.tries).toHaveLength(length + 10)
})

test('a session that left its group no longer tries a failed write', async ($, on) => {
  const at = world(on, {
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
  await open($, at)
  await at.clock.advance(1_000)
  at.isDiskBroken = true
  await state($, 'waiting', 'permission prompt')
  await at.clock.settle()
  await $.command.run({ command: 'master-session:master-session', args: 'off' } as Parameters<typeof $.command.run>[0])
  await at.clock.settle()
  at.isDiskBroken = false
  const { length } = at.tries
  await at.clock.advance(10 * 60_000)
  expect(at.tries).toHaveLength(length)
  expect(liveFiles(at)).toEqual([])
})

test('a sign of life that failed before its write is tried again as one', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  const before = at.writes.length
  at.isFolderLost = true
  await at.clock.advance(59_500)
  expect(at.writes).toHaveLength(before)
  at.isFolderLost = false
  await at.clock.advance(5_000)
  expect(at.writes).toHaveLength(before + 1)
})

/**
 * A `$` of the test's own, for what no hook of a test can cause: a timer that
 * throws, and a clock that fails for a while.
 */
function bare(on: On, files: Record<string, string>) {
  const clock = mock.clock(on, { now: T0 })
  const disk = fakeDisk(clock)
  for (const [path, text] of Object.entries(files)) disk.put(path, text)
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: 'C:/cfg', LOCALAPPDATA: 'C:/app' }
  const at = {
    clock,
    put: disk.put,
    cwd: 'D:/code/shop',
    isClockBroken: false,
    isDiskBroken: false,
    areTimersBroken: false,
    /** Timers asked for in vain. */
    refusals: 0,
    last: () => parseStatus(disk.files.get(`${LIVE}/${APP}.json`)?.text ?? ''),
  }
  const $ = {
    clock: {
      now: async () => {
        if (at.isClockBroken) throw new Error('no clock')
        return clock.now()
      },
      after: (ms: number, fn: () => void) => {
        if (at.areTimersBroken) {
          at.refusals += 1
          throw new Error('no timers')
        }
        let isOn = true
        void clock.sleep(ms).then(() => isOn && fn())
        return { cancel: () => void (isOn = false) }
      },
    },
    env: { get: async (name: string) => env[name] },
    store: { get: async () => undefined },
    state: { get: async () => ({ value: undefined, version: 0 }) },
    session: {
      id: async () => 'conversation-1',
      cwd: async () => at.cwd,
      info: async () => ({ transcriptPath: `${PROJECT}/conversation-1.jsonl`, state: { status: 'idle' } }),
    },
    agent: { list: async () => [] },
    fs: {
      list: async (path: string) => disk.list(path),
      stat: async (path: string) => disk.stat(path),
      read: async (path: string, part?: { offset?: number; length?: number }) => disk.read(path, part),
      write: async (path: string, text: string) => {
        if (at.isDiskBroken) throw new Error('EBUSY')
        disk.put(path, text)
      },
      remove: async (path: string) => disk.remove(path),
    },
  } as unknown as EngineInterface

  return { $, at }
}

test('a session goes on publishing after a write that failed in an unforeseen way', async (_, on) => {
  const { $, at } = bare(on, SUB)
  startPublishing($, () => undefined)
  await at.clock.advance(2_000)
  expect(at.last()?.cwd).toBe('D:/code/shop')

  Object.assign(at, { cwd: 'D:/code/web', isDiskBroken: true, areTimersBroken: true })
  publishAgain($)
  await at.clock.advance(2_000)
  expect(at.refusals).toBe(1)

  Object.assign(at, { isDiskBroken: false, areTimersBroken: false })
  publishAgain($)
  await at.clock.advance(2_000)
  expect(at.last()?.cwd).toBe('D:/code/web')
})

test('a look for the master that fails is not the last one', async (_, on) => {
  const { [MASTER_FILE]: _master, ...others } = SUB
  const { $, at } = bare(on, others)
  startPublishing($, () => undefined)
  await at.clock.advance(2_000)
  expect(at.last()?.title).toBe('billing-api')

  // What a look finds shows in the title, which it reads as well.
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1'], 'billing-api v2'))
  at.isClockBroken = true
  await at.clock.advance(30_000)
  at.isClockBroken = false
  expect(at.last()?.title).toBe('billing-api')
  await at.clock.advance(31_000)
  expect(at.last()?.title).toBe('billing-api v2')
})

test('a slow write holds up neither the calls nor a later write', async ($, on) => {
  const at = world(on, { files: SUB })
  await open($, at)
  await at.clock.advance(1_000)
  at.writeTakesMs = 4_000
  await call($, 'Read', { file_path: 'D:/code/shop/a.ts' })
  await at.clock.advance(1_500)
  const ran = await call($, 'Read', { file_path: 'D:/code/shop/b.ts' })
  expect(ran.result).toBe('ok')
  await at.clock.advance(10_000)

  expect(at.last().files.map(one => one.path)).toEqual(['b.ts', 'a.ts'])
})

test("at start, this plugin's files untouched for a day are deleted and nothing else is", async ($, on) => {
  const at = world(on, { files: SUB })
  const stale = T0 - 25 * HOUR
  at.put(`${LIVE}/${PEER}.json`, JSON.stringify(status({})), stale)
  at.put(`${LIVE}/notes.json`, '{"mine":true}', stale)
  at.put(`${LIVE}/copy.json`, JSON.stringify(status({})), stale)
  at.put(`${LIVE}/readme.txt`, 'hello', stale)
  at.put(`${LIVE}/${GROUP}.json`, JSON.stringify(status({ appId: GROUP, at: T0 - HOUR })), T0 - HOUR)
  await $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
  await at.clock.advance(1_000)

  expect([...at.disk.keys()].filter(path => path.startsWith(LIVE)).sort()).toEqual(
    [`${LIVE}/${GROUP}.json`, `${LIVE}/${APP}.json`, `${LIVE}/copy.json`, `${LIVE}/notes.json`, `${LIVE}/readme.txt`].sort(),
  )
})
