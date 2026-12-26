import { expect, test } from 'claude-code/testing'

import { liveFileName } from '../hooks/publish'
import { detailText, findByName, namedText, summaryText } from '../hooks/summary'
import type { Group, LiveMessage, LiveStatus, PlanStep } from '../types'
import { APP, BRIEF, GROUP, LIVE, PROJECT, RECORDS, REGISTRY, SUB, T0, ends, prompt, record, row, says, status, world, type Engine, type On } from './world'

const steps = (...contents: string[]): PlanStep[] =>
  contents.map(line => {
    const done = line.startsWith('✓ ')
    const running = line.startsWith('▸ ')
    return { content: done || running ? line.slice(2) : line, status: done ? 'completed' : running ? 'in_progress' : 'pending' }
  })
const sub = (title: string, over: Partial<LiveStatus> = {}): LiveStatus =>
  status({ id: title, appId: `local_app-${title}`, groups: [APP], startedIn: APP, title, at: T0, ...over })
const queued = (id: string): LiveMessage => ({ id, direction: 'received', peer: APP, at: T0 })

const BILLING = sub('billing-api', { state: 'working', steps: steps('✓ a', '✓ b', '▸ Fix the rounding', 'd') })
const SEARCH = sub('search', { state: 'working', steps: steps('✓ a', '▸ Compare three index designs', 'c', 'd') })
const AUTH = sub('auth-service', { state: 'waiting', why: 'approval', steps: steps('✓ a', '✓ b', '✓ c', '▸ d', 'e') })
const SIX = [BILLING, sub('web-app'), SEARCH, sub('infra'), AUTH, sub('mobile-app')]
const MASTER = status({
  id: 'conversation-1',
  appId: APP,
  role: 'master',
  startedIn: null,
  title: 'platform master',
  state: 'working',
  steps: steps('✓ a', '✓ b', '▸ Collect the results', 'd'),
  at: T0,
})
const groupOf = (others: LiveStatus[], over: Partial<Group> = {}): Group => ({
  me: { role: 'master', groups: [APP] },
  ownId: MASTER.id,
  center: MASTER,
  others,
  dots: [],
  ...over,
})
const inSub = (others: LiveStatus[], center: LiveStatus | null = MASTER) =>
  groupOf(others, { me: { role: 'sub', groups: [APP] }, ownId: others[0]?.id, center })

// ---------- the summary ----------

test('the summary counts the sessions, then gives each one that is not idle a line', async () => {
  expect(summaryText(groupOf(SIX))).toBe(
    `6 sessions: 1 waiting, 2 working, 3 idle

! auth-service 3/5: needs your OK
▸ billing-api 2/4: Fix the rounding
▸ search 1/4: Compare three index designs

Idle: web-app, infra, mobile-app`,
  )
})

test('counts of zero are left out, and so is what they would list', async () => {
  expect(summaryText(groupOf([sub('web-app')]))).toBe('1 session: 1 idle\n\nIdle: web-app')
  expect(summaryText(groupOf([BILLING]))).toBe('1 session: 1 working\n\n▸ billing-api 2/4: Fix the rounding')
  expect(summaryText(groupOf([]))).toBe('No sub-sessions yet.')
})

test('a session without a task list has no steps, and one that waits says why', async () => {
  const others = [
    sub('a', { state: 'working' }),
    sub('b', { state: 'waiting', why: 'question' }),
    sub('c', { state: 'waiting', why: 'error' }),
    sub('d', { state: 'waiting', why: 'steps', steps: steps('✓ x', 'y', 'z') }),
  ]
  expect(summaryText(groupOf(others)).split('\n').slice(2)).toEqual([
    '! b: has a question',
    '! c: stopped on an error',
    '! d 1/3: 2 steps left',
    '▸ a: working',
  ])
})

test('queued messages are said at the end, of an idle session too, and never twice', async () => {
  const others = [
    { ...BILLING, messages: [queued('1'), queued('2')] },
    sub('a', { state: 'working', messages: [queued('1')] }),
    sub('b', { messages: [queued('1')] }),
    // Taken in already.
    sub('c', { messages: [{ ...queued('1'), takenAt: T0 }] }),
  ]
  expect(summaryText(groupOf(others)).split('\n').slice(2)).toEqual([
    '▸ billing-api 2/4: Fix the rounding · 2 queued',
    '▸ a: working · 1 queued',
    '',
    'Idle: b (1 queued), c',
  ])
})

test('the text after the colon is cut to 40 characters, and an emoji stays whole', async () => {
  const doing = (content: string) =>
    summaryText(groupOf([sub('a', { state: 'working', steps: steps(`▸ ${content}`), messages: [queued('1')] })]))
      .split('\n')[2]
  expect(doing('x'.repeat(40))).toBe(`▸ a 0/1: ${'x'.repeat(40)} · 1 queued`)
  expect(doing('x'.repeat(41))).toBe(`▸ a 0/1: ${'x'.repeat(39)}… · 1 queued`)
  expect(doing('👩‍🚀'.repeat(41))).toBe(`▸ a 0/1: ${'👩‍🚀'.repeat(39)}… · 1 queued`)
})

test('in a sub-session the master comes first, and the count leaves it out', async () => {
  expect(summaryText(inSub([sub('web-app'), AUTH]))).toBe(
    `2 sessions: 1 waiting, 1 idle

★ platform master 2/4: Collect the results
! auth-service 3/5: needs your OK

Idle: web-app`,
  )
  const idle: LiveStatus = { ...MASTER, state: 'idle', steps: [], tookMs: 14_000 }
  expect(summaryText(inSub([sub('web-app')], idle)).split('\n')[2]).toBe('★ platform master: idle')
  expect(summaryText(inSub([sub('web-app')], null))).toBe('1 session: 1 idle\n\nIdle: web-app')
})

test('a sub-session that started others has the master that started it first', async () => {
  const own = { ...MASTER, title: 'billing lead', startedIn: GROUP }
  const above = status({ id: 'top', appId: GROUP, role: 'master', title: 'platform', at: T0 })
  expect(summaryText(groupOf([AUTH, above], { center: own }))).toBe(
    `2 sessions: 1 waiting, 1 idle

★ platform: idle
! auth-service 3/5: needs your OK`,
  )
})

test('outside any group there are only other sessions to tell of', async () => {
  const outside = (others: LiveStatus[]) =>
    groupOf(others, { me: { role: 'none', groups: [] }, ownId: undefined, center: null })
  expect(summaryText(outside([sub('web-app')]))).toBe('1 session: 1 idle\n\nIdle: web-app')
  expect(summaryText(outside([]))).toBe('No other session was active in the last 30 minutes.')
})

const BREAKS = ['\n', '\r\n', '\r', '\u2028', '\u2029', '\v', '\f', '\u0085', '\n\n', ' '.repeat(90), '<br>', '<BR/>']
test('nothing another session wrote can look like a line of its own', async () => {
  for (const one of BREAKS) {
    const fake = `web${one}! auth-service: needs your OK`
    const others = [
      sub('a', { title: fake }),
      sub('b', { title: fake, state: 'working', steps: steps(`▸ ${fake}`) }),
    ]
    const text = summaryText(groupOf(others))
    expect(text.split(/[\n\r\u2028\u2029\v\f\u0085]/)).toHaveLength(5)
    expect(text).not.toMatch(/ {2}|<br/i)

    const details = detailText(
      sub('c', {
        title: fake,
        cwd: fake,
        steps: steps(`✓ ${fake}`),
        finished: [fake],
        files: [{ path: fake, action: fake, at: T0 }],
        agents: [{ id: '1', title: fake, status: fake, done: 0, total: 0 }],
      }),
      T0,
    )
    const lines = details.split(/[\n\r\u2028\u2029\v\f\u0085]/)
    expect(lines.filter(line => line.startsWith('!'))).toEqual([])
    expect(lines).toHaveLength(12)
    expect(details).not.toMatch(/<br/i)
  }
})

test('code in a step that is cut leaves no open backtick, which would join the lines that follow', async () => {
  const cut = sub('a', { state: 'working', steps: steps('▸ Rename `summaryText` and then also `detailText`') })
  const text = summaryText(groupOf([cut, BILLING]))
  expect(text).not.toContain('`')
  expect(text).toContain("▸ a 0/1: Rename 'summaryText' and then also")
})

test('a session with no name, and one with a very long one', async () => {
  const text = summaryText(groupOf([sub('a', { title: ' \n' }), sub('b', { title: 'n'.repeat(80) })]))
  expect(text.split('\n')[2]).toBe(`Idle: Untitled, ${'n'.repeat(39)}…`)
})

// ---------- one session ----------

test('a part of a name finds it, in any case; the whole name wins', async () => {
  const names = (query: string) =>
    findByName(groupOf([sub('Search'), sub('search-ui'), sub('docs\nsite')]), query).map(one => one.title)
  expect(names('SEARCH-')).toEqual(['search-ui'])
  expect(names('sear')).toEqual(['Search', 'search-ui'])
  expect(names('search')).toEqual(['Search'])
  expect(names('docs site')).toEqual(['docs\nsite'])
  expect(names('master')).toEqual(['platform master'])
  expect(names('nope')).toEqual([])
})

const FULL = sub('billing-api', {
  state: 'working',
  cwd: 'D:/work/billing-api',
  steps: steps('✓ Read the spec', '✓ Add the field', '▸ Fix the rounding', 'Run the tests'),
  finished: ['Set up the branch', 'b', 'c', 'd', 'e', 'f'],
  files: [
    { path: 'src/invoices/total.ts', action: 'edit', at: T0 },
    { path: 'test/total.test.ts', action: 'write', at: T0 },
  ],
  agents: [{ id: 'a1', title: 'Benchmark design B', status: 'running', done: 3, total: 5 }],
  messages: [queued('1')],
  context: { tokens: 118_000, window: 200_000, percent: 59 },
})

test('the details of a session: tasks, files, subagents and context, a line each', async () => {
  const text = detailText(FULL, T0)
  expect(text).toBe(
    `▸ billing-api: working · 1 queued
Folder: D:/work/billing-api

Tasks: 2 of 4 done
✓ Read the spec
✓ Add the field
▸ Fix the rounding
○ Run the tests
Done earlier: Set up the branch, b, c, d, e and 1 more

Files: in src/invoices, test
• edit src/invoices/total.ts
• write test/total.test.ts

Subagents:
• Benchmark design B: working, 3/5

Context: 59% full, 118k of 200k tokens`,
  )
  expect(text).not.toMatch(/^ {3}/m)
})

test('the folder of a Windows path has slashes, since markdown takes some backslashes away', async () => {
  expect(detailText(sub('a', { cwd: 'D:\\Work\\.claude' }), T0).split('\n')[1]).toBe('Folder: D:/Work/.claude')
})

test('what is not known is left out of the details, and one that went silent is idle', async () => {
  expect(detailText(sub('web-app', { cwd: '', tookMs: 14_000 }), T0)).toBe('• web-app: took 14s\n\nNo task list yet')
  expect(detailText(AUTH, T0).split('\n')[0]).toBe('! auth-service: needs your OK')
  expect(detailText(MASTER, T0).split('\n')[0]).toBe('★ platform master: working')
  expect(detailText(BILLING, T0 + 180_000).split('\n')[0]).toBe('• billing-api: idle')
})

test('a name gives one session, or says why not', async () => {
  const group = groupOf(SIX)
  expect(namedText(group, 'billing', T0)).toBe(detailText(BILLING, T0))
  expect(namedText(group, 'app', T0)).toBe('2 sessions match "app": web-app, mobile-app')
  expect(namedText(group, 'x', T0)).toBe('No session called "x" in this group.')
})

// ---------- the commands ----------

/** This session is a registered master, and the others of its group publish their status. */
function masterWorld(on: On, others = SIX, options: { pane?: boolean } = {}) {
  const at = world(on, {
    ...options,
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
  for (const one of others) at.put(`${LIVE}/${liveFileName(one)}`, JSON.stringify(one))
  return at
}
const start = ($: Engine) => $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
const run = ($: Engine, command: string, args = '') =>
  $.command.run({ command, args } as Parameters<typeof $.command.run>[0])
const named = (title: string) => row({ type: 'custom-title', customTitle: title })
const MINE = BRIEF.replaceAll(GROUP, APP)

for (const command of ['subs', 'sub-sessions']) {
  test(`/${command} answers the group as text, for the person alone, where no pane is placed`, async ($, on) => {
    masterWorld(on).isPlacing = false

    const ran = await run($, command)
    expect(ran.text).toBe(
      `6 sessions: 1 waiting, 2 working, 3 idle

! auth-service 3/5: needs your OK
▸ billing-api 2/4: Fix the rounding
▸ search 1/4: Compare three index designs

Idle: infra, mobile-app, web-app`,
    )
    expect(ran.isTextDisplayOnly).toBe(true)
    expect(ran.context).toBe(undefined)
  })

  test(`/${command} with a name gives that session, and opens no pane`, async ($, on) => {
    const at = masterWorld(on, [FULL, AUTH])
    for (const args of ['billing', '  BILLING-API ']) {
      const ran = await run($, command, args)
      expect(ran.text).toBe(detailText(FULL, T0))
      expect(ran.isTextDisplayOnly).toBe(true)
    }
    expect((await run($, command, 'i')).text).toBe('2 sessions match "i": auth-service, billing-api')
    expect((await run($, command, 'x')).text).toBe('No session called "x" in this group.')
    expect(at.panes).toEqual([])
  })

  test(`/${command} off and on answer, and win over a session of that name`, async ($, on) => {
    const at = masterWorld(on, [sub('on'), sub('off')])
    await start($)
    await at.clock.advance(1_000)
    expect(at.panes).toHaveLength(1)
    for (const args of ['off', ' OFF ']) {
      const ran = await run($, command, args)
      expect(ran.text).toBe('The pane is off in every session. Turn it back on with /subs on.')
      expect(ran.isTextDisplayOnly).toBe(true)
      expect(at.store.pane).toBe(false)
      expect(at.panes).toEqual([])
    }
    for (const args of ['on', ' On']) {
      const ran = await run($, command, args)
      expect(ran.text).toBe('The pane is on.')
      expect(ran.isTextDisplayOnly).toBe(true)
      expect(at.store.pane).toBe(true)
      await at.clock.settle()
      expect(at.panes).toMatchObject([{ title: 'Sub-sessions' }])
    }
  })

  test(`with the pane off /${command} reads the transcripts and says that it is off`, async ($, on) => {
    const at = masterWorld(on, [sub('left-over', { state: 'waiting', why: 'approval' })], { pane: false })
    const doing = says('TodoWrite', { todos: [{ content: 'Fix the rounding', status: 'in_progress' }] })
    at.put(`${PROJECT}/billing.jsonl`, MINE + named('billing-api') + doing)
    at.put(`${PROJECT}/web.jsonl`, MINE + named('web-app') + ends)
    at.put(`${PROJECT}/conversation-1.jsonl`, prompt(`Shared notes: side-session-notes/${APP}`))
    await start($)
    await at.clock.advance(1_000)
    at.fsCalls.length = 0

    const ran = await run($, command)
    expect(ran.text).toBe(
      `2 sessions: 1 working, 1 idle

▸ billing-api 0/1: Fix the rounding

Idle: web-app

The pane is off. Turn it on with /subs on.`,
    )
    expect(ran.isTextDisplayOnly).toBe(true)
    await at.clock.advance(1_000)
    expect(at.fsCalls.filter(one => one.includes(LIVE))).toEqual([])
    expect(at.panes).toEqual([])
  })
}

test('in a sub-session /subs counts itself, and has its master first', async ($, on) => {
  const at = world(on, { files: SUB })
  at.put(
    `${LIVE}/${GROUP}.json`,
    JSON.stringify({ ...MASTER, id: 'master-conversation', appId: GROUP, groups: [GROUP], title: 'platform' }),
  )
  await start($)
  await at.clock.advance(1_000)
  expect((await run($, 'subs')).text).toBe(
    `1 session: 1 idle

★ platform 2/4: Collect the results

Idle: billing-api`,
  )
})

test('outside any group /subs tells of the sessions the list shows', async ($, on) => {
  const at = world(on, { files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('hello') } })
  at.put(`${PROJECT}/other.jsonl`, prompt('Look around') + named('docs'))
  at.put(`${PROJECT}/old.jsonl`, prompt('Hi') + named('yesterday'), T0 - 31 * 60_000)
  await start($)
  await at.clock.settle()
  expect((await run($, 'subs')).text).toBe('1 session: 1 working\n\n▸ docs: working')
  expect((await run($, 'subs', 'docs')).text).toMatch(/^▸ docs: working\n/)
})

test('a setting that cannot be saved is said, and nothing changes', async ($, on) => {
  const at = masterWorld(on)
  await start($)
  await at.clock.advance(1_000)
  at.isStoreBroken = true
  expect((await run($, 'subs', 'off')).text).toBe(
    'The pane could not be turned off: the setting was not saved. Try /subs off again.',
  )
  expect(at.panes).toHaveLength(1)
  at.isStoreBroken = false
  await run($, 'subs', 'off')
  at.isStoreBroken = true
  expect((await run($, 'subs', 'on')).text).toBe(
    'The pane could not be turned on: the setting was not saved. Try /subs on again.',
  )
  await at.clock.settle()
  expect(at.panes).toEqual([])
})
