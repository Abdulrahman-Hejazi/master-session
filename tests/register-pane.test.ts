import { expect, test } from 'claude-code/testing'

import { APP, BRIEF, GROUP, HOUR, LIVE, MASTER_FILE, PEER, PROJECT, RECORDS, REGISTRY, SUB, T0, prompt, record, report, row, starts, world, type Engine, type On } from './world'

const MINUTES = 60_000
const PANE = 'sub-sessions'

const start = ($: Engine) => $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
const edit = ($: Engine) =>
  $.tool.call({ tool: 'Edit', file_path: 'D:/code/shop/a.ts', old_string: 'a', new_string: 'b' } as Parameters<
    typeof $.tool.call
  >[0])
/** The ids of what this plugin adds to the model's instructions. */
const notesOf = async ($: Engine) => {
  const { sections } = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['desktop'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  return sections.map(section => section.id)
}
const base = (on: On) => on('prompt.compose', () => ({ sections: [] }))
const show = (at: ReturnType<typeof world>, isShown: boolean) => {
  at.panes = at.panes.map(pane => ({ ...pane, isShown }))
}
/** Transcripts are looked for in the projects folder, by the list and by the role check alike. */
const looks = (at: ReturnType<typeof world>) => at.fsCalls.filter(one => one === 'list C:/cfg/projects').length

test('the pane of a sub-session opens once, by itself, with its list read', async ($, on) => {
  const at = world(on, { files: SUB })
  at.isOpenedShown = false
  base(on)
  await start($)
  await at.clock.settle()
  expect(at.panes).toMatchObject([{ id: PANE, title: 'Session group' }])
  const ui = await $.ui.mount({
    plugin: 'master-session',
    component: 'Pane',
    requestId: PANE,
    surface: 'terminal',
    props: {
      title: 'Session group',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })
  // The master's row: its transcript has no title, so the start of its id.
  expect(await ui.find({ type: 'Text', text: /^master-c$/ })).toBeDefined()
  await ui.unmount()
  expect(await notesOf($)).toEqual(['master-session:sub-session'])

  at.panes = []
  await at.clock.advance(5 * MINUTES)
  expect(at.panes).toEqual([])
})

test('the list is read every 30 s while the pane is shown, and at once when it is shown again', async ($, on) => {
  const at = world(on, { files: SUB })
  await start($)
  await at.clock.advance(1_000)
  at.fsCalls.length = 0
  await at.clock.advance(2 * MINUTES)
  expect(looks(at)).toBe(4)

  show(at, false)
  await at.clock.advance(1_000)
  at.fsCalls.length = 0
  await at.clock.advance(10 * MINUTES)
  expect(at.fsCalls).toEqual([])

  show(at, true)
  await at.clock.advance(500)
  expect(looks(at)).toBe(1)
})

test('a closed pane is no longer asked about, and /subs brings it back', async ($, on) => {
  const at = world(on, { files: SUB })
  await start($)
  await at.clock.advance(1_000)
  at.panes = []
  await at.clock.advance(1_000)
  at.paneChecks = 0
  at.fsCalls.length = 0
  await at.clock.advance(10 * MINUTES)
  expect(at.paneChecks).toBe(0)
  expect(at.fsCalls).toEqual([])

  await $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
  at.fsCalls.length = 0
  await at.clock.advance(1 * MINUTES)
  expect(looks(at)).toBe(2)
})

test('a session outside any group opens no pane and reads nothing by the clock', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('hello') } })
  base(on)
  await start($)
  await at.clock.advance(1_000)
  at.fsCalls.length = 0
  await at.clock.advance(10 * MINUTES)
  expect(at.panes).toEqual([])
  expect(at.fsCalls).toEqual([])
  expect(await notesOf($)).toEqual([])
})

test('a pane opened with /subs is retitled when the session joins a group', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('hello') } })
  await start($)
  await at.clock.settle()
  await $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
  expect(at.panes).toMatchObject([{ title: 'Sessions' }])
  await $.tool.call({ tool: 'Bash', command: 'echo master-session-register' } as Parameters<typeof $.tool.call>[0])
  await at.clock.settle()
  expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
})

test('a pane that was open before a reload is followed again', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('hello') } })
  at.panes = [{ id: PANE, title: 'Sessions', isShown: true, isFocused: false, isPlaced: true }]
  await start($)
  await at.clock.advance(1_000)
  at.fsCalls.length = 0
  await at.clock.advance(1 * MINUTES)
  expect(looks(at)).toBe(2)
})

test('a session named into a group by its third prompt is one from that turn on', async ($, on) => {
  const at = world(on, {
    files: { ...SUB, [`${PROJECT}/conversation-1.jsonl`]: prompt('hi') },
  })
  base(on)
  await start($)
  let said = prompt('hi')
  for (const text of ['hi', 'and more', JSON.parse(BRIEF).message.content as string]) {
    if (text !== 'hi') said += prompt(text)
    at.put(`${PROJECT}/conversation-1.jsonl`, said)
    await $.turn.start({ text, turnId: text.slice(0, 5) })
    await at.clock.advance(1_000)
  }

  expect(await notesOf($)).toEqual(['master-session:sub-session'])
  expect(at.panes).toHaveLength(1)
})

/** A session that cleared into conversation 1; `first`, its first conversation, was last used `hours` ago. */
function clearedWorld(on: On, first: string | null, hours: number, second = prompt('Next')) {
  const at = world(on, {
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: second,
      [`${RECORDS}/${APP}.json`]: record(['conversation-0', 'conversation-1'], 'platform'),
    },
  })
  if (first !== null) at.put(`${PROJECT}/conversation-0.jsonl`, first, T0 - hours * HOUR)
  base(on)
  return at
}
const published = (at: ReturnType<typeof world>) => [...at.disk.keys()].filter(path => path.startsWith(LIVE))

for (const hours of [1, 25]) {
  test(`a session outside any group that got a message stays outside, ${hours} h later`, async ($, on) => {
    const at = clearedWorld(on, prompt('hello') + report(PEER), hours)
    await start($)
    await $.turn.start({ text: 'Next', turnId: 't1' })
    await at.clock.advance(1_000)
    expect(await notesOf($)).toEqual([])
    expect(published(at)).toEqual([])
    expect(at.panes).toEqual([])
  })

  test(`an unregistered master is no sub-session for a report, ${hours} h later`, async ($, on) => {
    const at = clearedWorld(on, prompt('Coordinate') + starts(APP) + report(PEER), hours)
    await start($)
    await $.turn.start({ text: 'Next', turnId: 't1' })
    await at.clock.advance(1_000)
    expect(await notesOf($)).toEqual([])
    // Its start_session calls count for a day.
    expect(published(at)).toEqual(hours < 24 ? [`${LIVE}/${APP}.json`] : [])
    if (hours < 24) expect(at.last()).toMatchObject({ role: 'master', startedIn: null, groups: [APP] })
  })

  test(`a registered master stays one that nobody started after a report, ${hours} h later`, async ($, on) => {
    const at = clearedWorld(on, prompt('Coordinate') + starts(APP) + report(PEER), hours)
    at.put(REGISTRY, 'conversation-1\t2026-12-05\n')
    await start($)
    await $.turn.start({ text: 'Next', turnId: 't1' })
    await at.clock.advance(1_000)
    expect(await notesOf($)).toEqual(['master-session:master'])
    expect(at.last()).toMatchObject({ role: 'master', startedIn: null, groups: [APP] })
  })

  for (const [kind, brief] of [['brief', BRIEF], ['message', report(GROUP, 'Review the plan.')]] as const) {
    test(`a sub-session started by a ${kind} is one after a /clear, ${hours} h later`, async ($, on) => {
      const at = clearedWorld(on, brief + report(PEER), hours, report(PEER))
      await start($)
      await $.turn.start({ text: 'Next', turnId: 't1' })
      await at.clock.advance(1_000)
      expect(await notesOf($)).toEqual(['master-session:sub-session'])
      expect(at.last()).toMatchObject({ role: 'sub', startedIn: GROUP, groups: [GROUP] })
    })
  }
}

test('a session opened by a message is a sub-session once the app lists it', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: report(GROUP, 'Review the plan.') } })
  base(on)
  await start($)
  await $.turn.start({ text: 'Review the plan.', turnId: 't1' })
  await at.clock.advance(1_000)
  // Until then it could be a report that opens a later conversation.
  expect(await notesOf($)).toEqual([])

  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1'], 'billing-api'))
  await edit($)
  await at.clock.advance(1_000)
  expect(await notesOf($)).toEqual(['master-session:sub-session'])
  expect(at.last()).toMatchObject({ role: 'sub', startedIn: GROUP })
})

test('with its first conversation gone, a report that opens a later one makes no sub-session', async ($, on) => {
  const at = clearedWorld(on, null, 0, report(PEER))
  await start($)
  await $.turn.start({ text: 'Next', turnId: 't1' })
  await at.clock.advance(1_000)
  expect(await notesOf($)).toEqual([])
  expect(published(at)).toEqual([])
})

test('registering opens the pane as a master, and off takes the role back', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
  base(on)
  on('command.run', () => ({ text: '' }))
  const run = (args: string) =>
    $.command.run({ command: 'master-session:master-session', args } as Parameters<typeof $.command.run>[0])
  await start($)
  await at.clock.settle()
  expect(at.panes).toEqual([])
  await run('')
  await at.clock.settle()
  expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
  expect(await notesOf($)).toEqual(['master-session:master'])
  expect((await edit($)).deny).toBeDefined()

  await at.clock.advance(1_000)
  at.fsCalls.length = 0
  await run('off')
  await at.clock.advance(500)
  // Once for the role, and once for the list of the pane on show.
  expect(looks(at)).toBe(2)
  expect(await notesOf($)).toEqual([])
  expect((await edit($)).deny).toBe(undefined)
})

test('a master stays guarded after a /clear once the app lists it, with its pane hidden', async ($, on) => {
  const at = world(on, {
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
  base(on)
  await start($)
  await at.clock.advance(1_000)
  show(at, false)
  at.session.id = 'conversation-2'
  await $.classic.SessionStart({ source: 'clear' })
  await at.clock.advance(2_000)
  at.put(`${RECORDS}/${APP}.json`, record(['conversation-1', 'conversation-2'], 'platform'))
  await at.clock.advance(40_000)

  expect(await notesOf($)).toEqual(['master-session:master'])
  expect((await edit($)).deny).toBeDefined()
  expect(at.disk.get(REGISTRY)?.text).toContain('conversation-2')
})

test('while the app does not list a session, the guard looks for it at most every 30 s', async ($, on) => {
  const at = world(on, { files: { [REGISTRY]: 'some-other-master\t2026-12-05\n', [MASTER_FILE]: row({ type: 'user' }) } })
  await start($)
  await at.clock.advance(31_000)
  at.fsCalls.length = 0
  for (let n = 0; n < 5; n += 1) await edit($)
  await at.clock.settle()

  expect(at.clock.now()).toBe(T0 + 31_000)
  expect(at.fsCalls.filter(one => one === 'list C:/app/Claude-Data').length).toBeLessThanOrEqual(2)
})

const mountTerminal = ($: Engine) =>
  $.ui.mount({
    plugin: 'master-session',
    component: 'Pane',
    requestId: PANE,
    surface: 'terminal',
    props: {
      title: 'Sub-sessions',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })
const setMaster = ($: Engine, args: '' | 'off') =>
  $.command.run({ command: 'master-session:master-session', args } as Parameters<typeof $.command.run>[0])
/** Lets the clock run until the transcripts were looked for `count` times more. */
async function untilLooked(at: ReturnType<typeof world>, count: number) {
  const before = looks(at)
  while (looks(at) < before + count) await at.clock.advance(50)
}

for (const isCheckSlow of [false, true]) {
  test(`off while the list that opens the pane is being read leaves no master's pane, its check ${isCheckSlow ? 'after' : 'before'} the read`, async ($, on) => {
    on('session.surfaces', () => ({ value: ['terminal'] }))
    on('command.run', () => ({ text: '' }))
    const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
    base(on)
    await start($)
    await at.clock.advance(1_000)
    at.listTakesMs = 1_000
    await setMaster($, '')
    // Once for the role, then for the list, which has the registry from before `off`.
    await untilLooked(at, 2)
    at.listTakesMs = isCheckSlow ? 3_000 : 0
    await setMaster($, 'off')
    await at.clock.advance(100_000)

    expect(await notesOf($)).toEqual([])
    expect(at.opens).toBe(0)
    const ui = await mountTerminal($)
    expect(await ui.find({ type: 'Text', text: /^Active in the last 30 minutes/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Sub-sessions · / })).toBe(undefined)
    await ui.unmount()
  })
}

test('off while a list read writes what it found is not undone by that', async ($, on) => {
  let isHeld = false
  on('state.get', async (_, e, next) => {
    if (isHeld && e.key === 'sessions') {
      isHeld = false
      await at.clock.sleep(5_000)
    }
    return next(e)
  })
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('command.run', () => ({ text: '' }))
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
  await start($)
  await at.clock.advance(1_000)
  await setMaster($, '')
  await at.clock.advance(1_000)
  isHeld = true
  const asked = $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
  await at.clock.advance(1_000)
  expect(isHeld).toBe(false)
  await setMaster($, 'off')
  await at.clock.advance(120_000)
  await asked
  const ui = await mountTerminal($)
  expect(await ui.find({ type: 'Text', text: /^Active in the last 30 minutes/ })).toBeDefined()
  await ui.unmount()
})

test('a role from before off, still being written, is not stored after it', async ($, on) => {
  let isHeld = false
  on('state.get', async (_, e, next) => {
    if (isHeld && e.key === 'me') {
      isHeld = false
      await at.clock.sleep(5_000)
    }
    return next(e)
  })
  const stored: string[] = []
  on('state.set', (_, e, next) => {
    if (e.key === 'me') stored.push(JSON.stringify(e.value))
    return next(e)
  })
  on('command.run', () => ({ text: '' }))
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
  await start($)
  await at.clock.advance(1_000)
  isHeld = true
  await setMaster($, '')
  await at.clock.advance(1_000)
  expect(isHeld).toBe(false)
  await setMaster($, 'off')
  await at.clock.advance(10_000)
  expect(stored.filter(one => one.includes('"role":"master"'))).toEqual([])
})

test('/subs titles the pane by the role its own list read found', async ($, on) => {
  // Within one event a read answers with what stood at first.
  let isOld = false
  on('state.get', (_, e, next) =>
    isOld && e.key === 'me' ? { value: { value: { shape: 'me-1', value: { role: 'none', groups: [] } }, version: 0 } } : next(e),
  )
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
  await start($)
  await at.clock.advance(1_000)
  at.put(REGISTRY, 'conversation-1\t2026-12-05\n')
  isOld = true
  await $.command.run({ command: 'subs', args: '' } as Parameters<typeof $.command.run>[0])
  isOld = false
  await at.clock.settle()
  expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
})

test('off takes the role back though its event still reads the role from before', async ($, on) => {
  // As the types allow: within one event a read answers with what stood at first.
  let isOld = false
  on('state.get', (_, e, next) =>
    isOld && e.key === 'me' ? { value: { value: { shape: 'me-1', value: { role: 'none', groups: [] } }, version: 0 } } : next(e),
  )
  on('state.set', (_, e, next) => {
    if (e.key === 'me') isOld = false
    return next(e)
  })
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('command.run', () => ({ text: '' }))
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
  await start($)
  await at.clock.advance(1_000)
  await setMaster($, '')
  await at.clock.advance(1_000)
  const ui = await mountTerminal($)
  expect(await ui.find({ type: 'Text', text: /^Sub-sessions · / })).toBeDefined()

  at.panes = []
  await at.clock.advance(1_000)
  isOld = true
  await setMaster($, 'off')
  await at.clock.advance(1_000)
  isOld = false
  expect(await ui.find({ type: 'Text', text: /^Sub-sessions · / })).toBe(undefined)
  await ui.unmount()
})

test('a list read that a new group overtook is repeated at the next look, not after 30 s', async ($, on) => {
  on('session.surfaces', () => ({ value: ['terminal'] }))
  const at = world(on, {
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
  await start($)
  await at.clock.advance(1_000)
  const ui = await mountTerminal($)
  at.listTakesMs = 1_000
  await untilLooked(at, 1)
  // While the list is read, this session starts one of another group.
  at.listTakesMs = 0
  at.put(`${PROJECT}/late.jsonl`, BRIEF + row({ type: 'custom-title', customTitle: 'late-sub' }))
  at.put(`${PROJECT}/conversation-1.jsonl`, prompt('Coordinate') + starts(GROUP))
  await $.tool.call({ tool: 'mcp__ccd_session__start_session', title: 'billing-api', prompt: '' } as unknown as Parameters<
    typeof $.tool.call
  >[0])
  await at.clock.advance(8_000)
  expect(await ui.find({ type: 'Text', text: /late-sub/ })).toBeDefined()
  await ui.unmount()
})

test('/subs that waited for a list read which was overtaken answers with what is there now', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('hello') } })
  const run = (args = '') => $.command.run({ command: 'subs', args } as Parameters<typeof $.command.run>[0])
  await start($)
  await at.clock.advance(1_000)
  await run()
  await at.clock.advance(1_000)
  at.listTakesMs = 1_000
  await untilLooked(at, 1)
  const asked = run()
  await at.clock.settle()
  at.listTakesMs = 0
  at.put(`${PROJECT}/other.jsonl`, prompt('Look') + row({ type: 'custom-title', customTitle: 'docs' }))
  await $.turn.start({ text: 'hello', turnId: 't1' })
  await at.clock.advance(8_000)
  expect((await asked).text).toContain('docs: working')
})
