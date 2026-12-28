// Holds what master session does, so that a mode added beside it cannot change it.
// Every expected text is written out here: imported from the code, it would
// follow a change instead of catching it.
import { expect, test } from 'claude-code/testing'

import type { LiveStatus } from '../types'
import { APP, GROUP, LIVE, PROJECT, RECORDS, REGISTRY, SUB, T0, prompt, record, status, world, type Engine, type On } from './world'

const EDIT_REFUSED =
  "Master session: code edits are blocked here. Route this to the owning sub-session (master-session skill, section 3) or write the plan as Markdown under docs/. Do not try another way. If this session shouldn't be the master, tell the user: only they can hand the role back."
const READ_REFUSED =
  'Master session: reading or searching code is blocked here. Route the question to the owning sub-session (master-session skill, sections 1 and 3); do not try another way. Docs (.md/.txt), memory, notes and session reports are still readable.'
const GIT_REFUSED =
  "Master session: git and graphify are blocked here (the master doesn't inspect repos). Ask the owning sub-session instead (master-session skill, sections 1 and 3)."
const ACTING_REFUSED =
  "Master session: glab and gh are read-only here. Looking is fine (an MR/PR, its comments, a pipeline or issue: view, list, status, checks, or a GET api call that doesn't return code); acting (posting, approving, merging, pushing, closing, creating), diffs and file contents belong to the owning sub-session (master-session skill, section 1)."
const REGISTRY_REFUSED =
  'Master session: the master-session registry, Claude settings and plugins are changed only by the user (`/master-session:master-session off` hands the role back). Leave them alone.'
const HIDDEN_REFUSED =
  "Master session: an encoded command can't be checked, so it is blocked here. Write the command out."

const MASTER_NOTE = `# Master session
This session is registered as the master session. Follow the master-session skill: load it
with the Skill tool now if it is not loaded yet. A guard in the master-session plugin blocks
code edits, code reading, git and acting with glab/gh in this session.`
const SUB_SESSION_NOTE = `# Master-session group
This session is a sub-session: a master session coordinates its group and watches each
sub-session's progress in a pane that reads your task list. Keep that list current: mark
steps done as you finish them, and add steps when the work grows, so the master sees an
accurate percentage. Leave hand-over notes and long reports in the shared notes folder
named in your first message.`

/** What the world's tools answer: the call went through. */
const RAN = { result: 'ok' }
/** Each call, and what a master is told when it may not make it. */
const CALLS: { name: string; call: Record<string, unknown>; deny?: string }[] = [
  {
    name: 'Edit of code',
    call: { tool: 'Edit', file_path: 'src/a.ts', old_string: 'a', new_string: 'b' },
    deny: `${EDIT_REFUSED} (blocked path: src/a.ts)`,
  },
  { name: 'Edit of a plan', call: { tool: 'Edit', file_path: 'docs/a.md', old_string: 'a', new_string: 'b' } },
  { name: 'Read of code', call: { tool: 'Read', file_path: 'src/a.ts' }, deny: `${READ_REFUSED} (blocked path: src/a.ts)` },
  { name: 'Read of a text file', call: { tool: 'Read', file_path: 'a.txt' } },
  { name: 'Read of a PDF', call: { tool: 'Read', file_path: 'a.pdf' } },
  { name: 'Grep everywhere', call: { tool: 'Grep', pattern: 'total' }, deny: READ_REFUSED },
  { name: 'Grep in Markdown', call: { tool: 'Grep', pattern: 'total', glob: '*.md' } },
  { name: 'git status', call: { tool: 'Bash', command: 'git status' }, deny: GIT_REFUSED },
  { name: 'gh pr view', call: { tool: 'Bash', command: 'gh pr view 1' } },
  { name: 'gh pr merge', call: { tool: 'Bash', command: 'gh pr merge 1' }, deny: ACTING_REFUSED },
  { name: 'ls', call: { tool: 'Bash', command: 'ls' } },
  { name: 'a write to the registry', call: { tool: 'Bash', command: 'echo > ~/.claude/master-sessions.txt' }, deny: REGISTRY_REFUSED },
  { name: 'an encoded command', call: { tool: 'Bash', command: 'pwsh -enc ZwBpAHQA' }, deny: HIDDEN_REFUSED },
  { name: 'Agent', call: { tool: 'Agent', subagent_type: 'Explore', description: 'Look around', prompt: 'Look around' } },
]

/** The three sessions that master session tells apart, each with the app's record of it. */
const SESSIONS = {
  'a registered master': {
    [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
    [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
    [REGISTRY]: 'conversation-1\t2026-12-05\n',
  },
  'a sub-session': SUB,
  'a session in neither mode': {
    [`${PROJECT}/conversation-1.jsonl`]: prompt('Hello'),
    [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'scratch'),
  },
}
type Kind = keyof typeof SESSIONS
const KINDS = Object.keys(SESSIONS) as Kind[]

const STEPS: LiveStatus['steps'] = [
  { content: 'Read the invoices', status: 'completed' },
  { content: 'Fix the rounding', status: 'in_progress' },
  { content: 'Test it', status: 'pending' },
]
/** Two sub-sessions of the master. */
const TWO = [
  status({ id: 'billing', appId: 'local_app-billing', groups: [APP], startedIn: APP, title: 'billing-api', at: T0, state: 'working', steps: STEPS }),
  status({ id: 'web', appId: 'local_app-web', groups: [APP], startedIn: APP, title: 'web-app', at: T0 }),
]
/** Around the sub-session: its master, and another that this one started. */
const AROUND = [
  status({ id: 'master-conversation', appId: GROUP, role: 'master', startedIn: null, title: 'platform', at: T0 }),
  status({ id: 'search', appId: 'local_app-search', groups: [GROUP], startedIn: GROUP, title: 'search', at: T0, state: 'working', steps: STEPS }),
]
const EXPLORE = { id: 'a1', description: 'Look around', type: 'Explore', status: 'running', cwd: 'D:/code/shop', label: '', startTime: T0 }

/** One of the three, started in the desktop app, with its role found. */
async function opened($: Engine, on: On, kind: Kind, { others = [] as LiveStatus[], agents = [] as unknown[] } = {}) {
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  on('command.run', () => ({ text: 'The skill runs.' }))
  const at = world(on, { files: SESSIONS[kind] })
  at.agents = agents
  for (const one of others) at.put(`${LIVE}/${one.appId}.json`, JSON.stringify(one))
  await $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
  await at.clock.advance(2_000)

  return at
}
const call = ($: Engine, args: Record<string, unknown>) => $.tool.call(args as Parameters<typeof $.tool.call>[0])
const run = ($: Engine, command: string, args = '') =>
  $.command.run({ command, args } as Parameters<typeof $.command.run>[0])
const compose = ($: Engine) =>
  $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['desktop'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
const mount = ($: Engine) =>
  $.ui.mount({
    plugin: 'master-session',
    component: 'Pane',
    requestId: 'sub-sessions',
    surface: 'desktop',
    props: {
      title: 'Sub-sessions',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })

// ---------- the guard ----------

for (const [who, agent] of [['the master', {}], ['a subagent of the master', { agentId: 'a1' }]] as const) {
  for (const { name, call: args, deny } of CALLS) {
    test(`${who}: ${name} ${deny === undefined ? 'goes through' : 'is refused, in these words'}`, async ($, on) => {
      await opened($, on, 'a registered master', { agents: [EXPLORE] })
      expect(await call($, { ...args, ...agent })).toEqual(deny === undefined ? RAN : { deny })
    })
  }
}

for (const kind of ['a sub-session', 'a session in neither mode'] as const) {
  test(`${kind} is refused nothing, and neither is its subagent`, async ($, on) => {
    await opened($, on, kind, { agents: [EXPLORE] })
    for (const { name, call: args } of CALLS) {
      expect([name, await call($, args)]).toEqual([name, RAN])
      expect([name, await call($, { ...args, agentId: 'a1' })]).toEqual([name, RAN])
    }
  })
}

// ---------- the notes to the model ----------

const BASE = { id: 'intro', text: 'base', scope: 'shared' }
const NOTES: Record<Kind, unknown[]> = {
  'a registered master': [BASE, { id: 'master-session:master', text: MASTER_NOTE, scope: 'session' }],
  'a sub-session': [BASE, { id: 'master-session:sub-session', text: SUB_SESSION_NOTE, scope: 'session' }],
  'a session in neither mode': [BASE],
}
for (const kind of KINDS) {
  test(`the prompt of ${kind} has exactly these sections`, async ($, on) => {
    await opened($, on, kind)
    expect((await compose($)).sections).toEqual(NOTES[kind])
  })
}

// ---------- /subs ----------

// Two spaces before a line break: the answer is drawn as markdown.
const SUBS: Record<Kind, { others: LiveStatus[]; text: string }> = {
  'a registered master': {
    others: TWO,
    text: '2 sessions: 1 working, 1 idle\n\n▸ billing-api 1/3: Fix the rounding\n\nIdle: web-app',
  },
  'a sub-session': {
    others: AROUND,
    text: '2 sessions: 1 working, 1 idle\n\n★ platform: idle  \n▸ search 1/3: Fix the rounding\n\nIdle: billing-api',
  },
  'a session in neither mode': {
    // Status files are ignored outside a group: these two do not show.
    others: TWO,
    text: 'No other session was active in the last 30 minutes.',
  },
}
for (const kind of KINDS) {
  for (const agents of [[], [EXPLORE]]) {
    test(`/subs in ${kind} answers this${agents.length > 0 ? ', and does not count a running subagent' : ''}`, async ($, on) => {
      await opened($, on, kind, { others: SUBS[kind].others, agents })
      for (const command of ['subs', 'sub-sessions']) {
        expect((await run($, command)).text).toBe(SUBS[kind].text)
      }
    })
  }
}

test('/subs in a master with no sub-sessions says so, whatever subagents run', async ($, on) => {
  await opened($, on, 'a registered master', { agents: [EXPLORE] })
  expect((await run($, 'subs')).text).toBe('No sub-sessions yet.')
})

test('/subs with the name of the master lists its subagent', async ($, on) => {
  await opened($, on, 'a registered master', { others: TWO, agents: [EXPLORE] })
  expect((await run($, 'subs', 'platform')).text).toBe(
    '★ platform: idle  \nFolder: D:/code/shop\n\nNo task list yet\n\nSubagents:  \n• Look around: working',
  )
  expect((await run($, 'subs', 'Look around')).text).toBe('No session called "Look around" in this group.')
})

// ---------- the pane ----------

type Ui = Awaited<ReturnType<typeof mount>>
const drawingOf = async (ui: Ui) => (await ui.findAll({ type: 'Svg' })).find(one => one.props.isInteractive)?.props
const nodeButtons = async (ui: Ui) =>
  (await ui.findAll({ type: 'Button' })).map(one => one.key ?? '').filter(key => key.startsWith('node:')).sort()
const textsOf = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(one => one.text)

test('the diagram of a master draws its sub-sessions alone; its subagent shows in the details', async ($, on) => {
  await opened($, on, 'a registered master', { others: TWO, agents: [EXPLORE] })
  const ui = await mount($)

  const drawing = await drawingOf(ui)
  expect(drawing?.alt).toBe(
    'Session group. Master platform, this session: Idle. billing-api: Working, 1 of 3 steps done. web-app: Idle.',
  )
  const source = String(drawing?.source)
  expect(source.match(/<g class="node [a-z]+">/g)).toEqual([
    '<g class="node master">',
    '<g class="node working">',
    '<g class="node idle">',
  ])
  expect(source.match(/<line class="[a-z ]+"/g)).toEqual(['<line class="link"', '<line class="link"'])
  expect(source).not.toContain('Look around')
  expect(await nodeButtons(ui)).toEqual(['node:billing', 'node:conversation-1', 'node:web'])
  expect(await textsOf(ui)).toContain('1 working, 0 waiting, 1 idle')

  await ui.press({ key: 'node:conversation-1' })
  const details = await textsOf(ui)
  expect(details.slice(details.indexOf('Subagents'))).toEqual(['Subagents', 'Look around', 'Working', 'Context', 'Not measured yet'])
  await ui.unmount()
})

test('the diagram of a sub-session draws the sessions alone; its subagent shows in its own details', async ($, on) => {
  await opened($, on, 'a sub-session', { others: AROUND, agents: [EXPLORE] })
  const ui = await mount($)

  const drawing = await drawingOf(ui)
  expect(drawing?.alt).toBe(
    'Session group. Master platform: Idle. billing-api, this session: Idle. search: Working, 1 of 3 steps done.',
  )
  const source = String(drawing?.source)
  expect(source.match(/<g class="node [a-z]+">/g)).toEqual([
    '<g class="node master">',
    '<g class="node idle">',
    '<g class="node working">',
  ])
  expect(source.match(/<line class="[a-z ]+"/g)).toEqual(['<line class="link"', '<line class="link"'])
  expect(source).not.toContain('Look around')
  expect(await nodeButtons(ui)).toEqual(['node:conversation-1', 'node:master-conversation', 'node:search'])
  expect(await textsOf(ui)).toContain('1 working, 0 waiting, 1 idle')

  await ui.press({ key: 'node:conversation-1' })
  const details = await textsOf(ui)
  expect(details.slice(details.indexOf('Subagents'))).toEqual(['Subagents', 'Look around', 'Working', 'Context', 'Not measured yet'])
  await ui.unmount()
})

test('the pane of a session in neither mode is a list, with its subagent under its own heading', async ($, on) => {
  await opened($, on, 'a session in neither mode', { others: TWO, agents: [EXPLORE] })
  // The pane does not open by itself here: /subs opens it, and reads its list.
  await run($, 'subs')
  const ui = await mount($)

  expect(await drawingOf(ui)).toBe(undefined)
  expect(await nodeButtons(ui)).toEqual([])
  expect(await textsOf(ui)).toEqual([
    'Active in the last 30 minutes · 0',
    'No other session was active. Register a master with /master-session:master-session to follow a group here.',
    'Subagents · 1',
    'Look around',
    // The state is a coloured text inside another.
    'Working',
    'Working',
    'No task list yet',
  ])
  await ui.unmount()
})

// ---------- the list of masters ----------

for (const command of ['master-session:master-session', 'master-session']) {
  test(`/${command} adds this session to the list, and off takes it off`, async ($, on) => {
    const at = await opened($, on, 'a session in neither mode')
    at.put(REGISTRY, 'zebra-session\t2026-12-04\nanother-session\t2026-12-01\n')
    expect((await run($, command)).text).toBe('The skill runs.')
    expect(at.disk.get(REGISTRY)?.text).toBe(
      'another-session\t2026-12-01\nconversation-1\t2026-12-05\nzebra-session\t2026-12-04\n',
    )
    expect((await run($, command, 'off')).text).toBe(
      'This session is no longer the master: the master-session guard is off here.',
    )
    expect(at.disk.get(REGISTRY)?.text).toBe('another-session\t2026-12-01\nzebra-session\t2026-12-04\n')
  })
}

test('the list is made with its first master, and is empty once that one is off', async ($, on) => {
  const at = await opened($, on, 'a session in neither mode')
  await run($, 'master-session:master-session')
  expect(at.disk.get(REGISTRY)?.text).toBe('conversation-1\t2026-12-05\n')
  await run($, 'master-session:master-session', 'off')
  expect(at.disk.get(REGISTRY)?.text).toBe('')
})

for (const kind of ['a sub-session', 'a session in neither mode'] as const) {
  test(`${kind} is not put on the list by its calls or its prompt`, async ($, on) => {
    const at = await opened($, on, kind)
    await compose($)
    for (const { call: args } of CALLS) await call($, args)
    expect(at.disk.has(REGISTRY)).toBe(false)
  })
}
