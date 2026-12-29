// Master agent as a session meets it: the commands, the guard and the note,
// through the whole plugin.
import { expect, test } from 'claude-code/testing'

import { briefVerdict } from '../hooks/crew-brief'
import { TYPES } from '../hooks/crew-guard'
import type { AgentType } from '../types'
import { APP, GROUP, PEER, PROJECT, RECORDS, REGISTRY, SUB, prompt, record, slashes, world, type Engine, type On } from './world'

const CREW = 'C:/cfg/master-agents.txt'
/** Where the session runs. */
const FOLDER = 'D:/code/shop'
const TODAY = '2026-12-05'
const line = (mode: string, id = 'conversation-1', day = TODAY) => `${id}\t${day}\t${mode}\n`
const REGISTERED = `conversation-1\t${TODAY}\n`
const OTHERS = line('keep', 'zebra-session', '2026-12-04')

const QUESTION =
  'How should agents work in this session? ' +
  'Keep them: each agent stays and remembers its work until the session ends. ' +
  'Per task: each agent does one task, writes its file and is gone.'
const ON = 'master-session:master-agent'
const RAN = { result: 'ok' }
const REGISTER = { tool: 'Bash', command: 'echo master-session-register' }
const READ_CODE = { tool: 'Read', file_path: 'src/a.ts' }
const EDIT_CODE = { tool: 'Edit', file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }

const TOPIC = 'docs/master-agent/2026-12-05-refunds'
/** The form that the master-agent skill gives, word for word: the test kit can't read the skill itself. */
const BRIEF_FORM = `Task: <what to do, in the user's words where they matter>
Folder: <the one repository or folder to work in>
Read first: <earlier handover files, or none>
Done when: <what done looks like>
Rules from the user: <what they said about git, connectors or style, or none>
Handover file: docs/master-agent/<yyyy-mm-dd>-<topic>/<nn>-<type>.md`
const briefFor = (type: AgentType, number = '01') =>
  BRIEF_FORM.replace('<yyyy-mm-dd>-<topic>', '2026-12-05-refunds')
    .replace('<nn>-<type>', `${number}-${type}`)
    .replace('Folder: <the one repository or folder to work in>', 'Folder: .')
    .replace(/<[^>]+>/g, 'none')

const PLAIN = {
  [`${PROJECT}/conversation-1.jsonl`]: prompt('Hello'),
  [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'scratch'),
}

type Options = { crew?: string | null; files?: Record<string, string>; locked?: 'read' | 'write' }

/** A session started in the desktop app. `crew` is master agent's list on disk; null leaves the file out. */
async function opened($: Engine, on: On, { crew = '', files = PLAIN, locked }: Options = {}) {
  /** What fails with the list: it can start, and end, while the session runs. */
  const lock = { on: locked }
  /** What the user picks in the box; '' closes it. */
  const user = { pick: '', boxes: [] as { question: string; list: string | undefined }[] }
  const commands: Record<string, unknown>[] = []
  /** The writes of the list, the boxes and the runs of a skill, in their order. */
  const order: string[] = []
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const question = (e.questions as { question: string }[])[0]?.question ?? ''
    user.boxes.push({ question, list: at.disk.get(CREW)?.text })
    order.push('box')
    return { result: { questions: e.questions, answers: user.pick ? { [question]: user.pick } : {} } } as never
  })
  on('fs.read', { path: /master-agents\.txt$/ }, (_, e, next) => {
    if (lock.on === 'read') return { deny: 'EBUSY' } as never
    return at.disk.has(slashes(e.path)) ? next(e) : ({ deny: 'ENOENT' } as never)
  })
  on('fs.write', { path: /master-agents\.txt$/ }, (_, e, next) => {
    order.push('write')
    return lock.on === 'write' ? ({ deny: 'EPERM' } as never) : next(e)
  })
  on('fs.exists', (_, e) => ({ value: slashes(e.path) === FOLDER || at.disk.has(slashes(e.path)) }))
  on('command.register', { name: 'agent-mode' }, (_, e) => {
    commands.push({ ...e })
    return { value: undefined } as never
  })
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  on('command.run', () => {
    order.push('skill')
    return { text: 'The skill runs.' }
  })
  on('agent.spawn', (_, e) => {
    const id = `agent-${at.agents.length + 1}`
    at.agents.push({ id, type: e.subagentType, description: e.description, name: `${e.description}-name`, status: 'running' })
    return { model: 'claude-opus-5-5', agentId: id }
  })
  on('agent.report', (_, e) => ({ text: e.text, review: 'none' }) as never)
  on('agent.offer', () => ({ isOffered: true }))
  const at = world(on, { files })
  if (crew !== null) at.put(CREW, crew)
  await $.session.start({ cwd: FOLDER, surface: 'desktop', isInteractive: true })
  await at.clock.advance(2_000)

  return Object.assign(at, { user, lock, commands, order, list: () => at.disk.get(CREW)?.text })
}
type World = Awaited<ReturnType<typeof opened>>

const call = ($: Engine, args: Record<string, unknown>) => $.tool.call(args as Parameters<typeof $.tool.call>[0])
const denied = async ($: Engine, args: Record<string, unknown>) => (await call($, args)).deny
const run = async ($: Engine, command: string, args = '') =>
  (await $.command.run({ command, args } as Parameters<typeof $.command.run>[0])).text
const compose = async ($: Engine) =>
  (
    await $.prompt.compose({
      model: 'claude-opus-5-5',
      promptModel: 'claude-opus-5-5',
      surfaces: ['desktop'],
      tools: [],
      outputStyle: null,
      traits: [],
    })
  ).sections.slice(1)

/** Starts an agent of ours and answers its id. */
async function started($: Engine, type: AgentType, number = '01') {
  const answer = await $.agent.spawn({
    tool_use_id: `toolu_${type}`,
    subagentType: `master-session:${type}`,
    description: `refunds-${type}`,
    prompt: briefFor(type, number),
    background: false,
    fork: false,
  } as unknown as Parameters<typeof $.agent.spawn>[0])

  if (answer.agentId === undefined) throw new Error(`The ${type} did not start: ${answer.deny}`)
  return answer.agentId
}
/** An agent that wrote its file and waits. */
async function waiting($: Engine, at: World, type: AgentType) {
  const agentId = await started($, type)
  at.put(`${FOLDER}/${TOPIC}/01-${type}.md`, '## Asked\nThe refund.')
  await $.agent.report({ agentId, subagentType: `master-session:${type}`, status: 'completed', text: 'Done.' } as never)

  return agentId
}
const moreWork = (to: string, type: AgentType) => ({ tool: 'SendMessage', to, message: briefFor(type, '02') })
const GONE = 'Master agent: this agent is gone. Start a new one and name the files it should read.'

// ---------- turning it on ----------

for (const command of [ON, 'master-agent']) {
  test(`/${command} turns the mode on, asks, and then runs the skill`, async ($, on) => {
    const at = await opened($, on, { crew: OTHERS, files: { ...PLAIN, [REGISTRY]: REGISTERED } })
    expect(await run($, command)).toBe('The skill runs.')

    // On the list before the box, which saves nothing for a session that isn't there.
    expect(at.user.boxes).toEqual([{ question: QUESTION, list: line('ask') + OTHERS }])
    expect(at.order).toEqual(['write', 'box', 'skill'])
    expect(at.list()).toBe(line('ask') + OTHERS)
    expect(at.disk.get(REGISTRY)?.text).toBe('')
  })
}

test('it also turns on where there is no list yet', async ($, on) => {
  const at = await opened($, on, { crew: null })
  at.user.pick = 'Keep them'
  await run($, ON)

  expect(at.list()).toBe(line('keep'))
  expect(at.disk.has(REGISTRY)).toBe(false)
})

for (const [pick, after] of [['', 'keep'], ['what do you mean?', 'keep'], ['Per task', 'task']] as const) {
  test(`turned on again, the box comes again: "${pick}" leaves ${after}`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep') })
    at.user.pick = pick
    expect(await run($, ON)).toBe('The skill runs.')

    expect(at.user.boxes).toEqual([{ question: `${QUESTION} Now: Keep them.`, list: line('keep') }])
    expect(at.list()).toBe(line(after))
  })
}

test('"Per task" in that box lets go of the agents that wait', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const id = await waiting($, at, 'explorer')
  at.user.pick = 'Per task'
  await run($, ON)
  // Back to keeping them: one that was let go doesn't come back.
  await run($, 'agent-mode', 'keep')

  expect(await denied($, moreWork(id, 'explorer'))).toBe(GONE)
})

for (const locked of ['read', 'write'] as const) {
  test(`when the list fails to ${locked}, it says so, and nothing else happens`, async ($, on) => {
    const at = await opened($, on, { locked, files: { ...PLAIN, [REGISTRY]: REGISTERED } })
    expect(await run($, ON)).toBe('Could not update ~/.claude/master-agents.txt, so master agent is not on here.')

    expect(at.order).toEqual(locked === 'write' ? ['write'] : [])
    expect(at.disk.get(REGISTRY)?.text).toBe(REGISTERED)
  })
}

// ---------- turning it off ----------

test('off takes this session off the list and runs nothing', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') + OTHERS })
  expect(await run($, ON, ' OFF ')).toBe(
    'Master agent is off here. Agents still at work finish their task within their limits.',
  )
  expect(at.list()).toBe(OTHERS)
  expect(at.order).toEqual(['write'])
  expect(await compose($)).toEqual([])
  expect(await call($, READ_CODE)).toEqual(RAN)
})

test('off says so when the list cannot be written', async ($, on) => {
  await opened($, on, { crew: line('keep'), locked: 'write' })
  expect(await run($, ON, 'off')).toBe('Could not update ~/.claude/master-agents.txt, so master agent is still on.')
  expect(await denied($, READ_CODE)).toStartWith("Master agent: the master doesn't open code.")
})

test('off lets go of the agents that wait, also for when the mode is on again', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const id = await waiting($, at, 'explorer')
  await run($, ON, 'off')
  at.user.pick = 'Keep them'
  await run($, ON)

  expect(await denied($, moreWork(id, 'explorer'))).toBe(GONE)
})

for (const command of ['master-session:master-session', 'master-session']) {
  test(`/${command} takes the place of master agent`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep') + OTHERS })
    expect(await run($, command)).toBe('The skill runs.')

    expect(at.list()).toBe(OTHERS)
    expect(at.disk.get(REGISTRY)?.text).toBe(REGISTERED)
    expect(at.user.boxes).toEqual([])
    expect((await compose($)).map(section => section.id)).toEqual(['master-session:master'])
  })
}

test('master session does not take its place when the list cannot be written', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), locked: 'write' })
  expect(await run($, 'master-session:master-session')).toBe(
    'Could not update ~/.claude/master-agents.txt, so master agent is still on.',
  )

  expect(at.order).not.toContain('skill')
  expect(at.disk.has(REGISTRY)).toBe(false)
  expect((await compose($)).map(section => section.id)).toEqual(['master-session:agents'])
})

// ---------- /agent-mode ----------

const KEEP_SAID = 'Agents now stay and remember their work until the session ends.'
const TASK_SAID = 'Each agent now does one task and is gone. Waiting agents were let go; those at work finish first.'
const OFF_SAID = "Master agent isn't on here. Turn it on with /master-session:master-agent."

test('/agent-mode is offered with its words, and answers while the session is busy', async ($, on) => {
  const { commands } = await opened($, on)
  expect(commands.filter(one => one.name === 'agent-mode')).toMatchObject([{ argumentHint: '[keep | task]', immediate: true }])
})

for (const [args, was, said, mode] of [
  ['keep', 'task', KEEP_SAID, 'keep'],
  ['task', 'keep', TASK_SAID, 'task'],
  [' Keep ', 'ask', KEEP_SAID, 'keep'],
  ['forever', 'keep', 'Use /agent-mode keep or /agent-mode task.', 'keep'],
] as const) {
  test(`/agent-mode "${args}" with ${was} on answers at once`, async ($, on) => {
    const at = await opened($, on, { crew: line(was) })
    expect(await run($, 'agent-mode', args)).toBe(said)
    expect(at.list()).toBe(line(mode))
    expect(at.user.boxes).toEqual([])
  })
}

for (const [was, pick, said, mode] of [
  ['keep', 'Per task', TASK_SAID, 'task'],
  ['task', 'Keep them', KEEP_SAID, 'keep'],
  ['keep', '', 'Nothing changed: agents work "Keep them".', 'keep'],
  ['task', 'whatever is best', 'Nothing changed: agents work "Per task".', 'task'],
  ['ask', '', 'Nothing chosen yet. The box comes again before the next agent starts.', 'ask'],
] as const) {
  test(`/agent-mode alone with ${was} on asks: "${pick}"`, async ($, on) => {
    const at = await opened($, on, { crew: line(was) })
    at.user.pick = pick
    expect(await run($, 'agent-mode')).toBe(said)
    expect(at.user.boxes.length).toBe(1)
    expect(at.list()).toBe(line(mode))
  })
}

for (const [args, pick] of [['task', ''], ['', 'Per task']] as const) {
  test(`/agent-mode "${args}" to per task lets go of the agents that wait`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep') })
    const id = await waiting($, at, 'explorer')
    at.user.pick = pick
    await run($, 'agent-mode', args)
    await run($, 'agent-mode', 'keep')

    expect(await denied($, moreWork(id, 'explorer'))).toBe(GONE)
  })
}

for (const args of ['', 'keep', 'forever']) {
  test(`/agent-mode "${args}" with the mode off says how to turn it on`, async ($, on) => {
    const at = await opened($, on, { crew: OTHERS })
    expect(await run($, 'agent-mode', args)).toBe(OFF_SAID)
    expect(at.list()).toBe(OTHERS)
    expect(at.user.boxes).toEqual([])
  })
}

test('/agent-mode says so when the choice cannot be saved', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), locked: 'write' })
  at.user.pick = 'Per task'
  for (const args of ['task', '']) {
    expect(await run($, 'agent-mode', args)).toBe('Could not update ~/.claude/master-agents.txt, so nothing changed.')
  }
})

// ---------- the guard ----------

test('the master plans in Markdown, and is refused the rest', async ($, on) => {
  await opened($, on, { crew: line('keep') })

  expect(await denied($, READ_CODE)).toStartWith("Master agent: the master doesn't open code.")
  expect(await denied($, { ...READ_CODE, file_path: 'a.txt' })).toStartWith("Master agent: the master doesn't open code.")
  expect(await denied($, EDIT_CODE)).toStartWith('Master agent: the master changes only .md files.')
  expect(await denied($, { tool: 'Bash', command: 'ls' })).toStartWith('Master agent: the master runs no commands.')
  expect(await call($, { ...EDIT_CODE, file_path: `${TOPIC}/00-plan.md` })).toEqual(RAN)
})

test('each agent is held to its own type, brief and file', async ($, on) => {
  await opened($, on, { crew: line('keep') })
  const implementer = await started($, 'implementer')
  const reviewer = await started($, 'reviewer', '02')
  const own = `${TOPIC}/02-reviewer.md`

  expect(await call($, { ...EDIT_CODE, agentId: implementer })).toEqual(RAN)
  expect(await denied($, { ...EDIT_CODE, agentId: reviewer })).toStartWith('Master agent: this agent changes no file')
  expect(await call($, { tool: 'Write', file_path: own, content: 'x', agentId: reviewer })).toEqual(RAN)
  expect(await denied($, { tool: 'Write', file_path: own, content: 'x', agentId: implementer })).toStartWith(
    'Master agent: in docs/master-agent an agent writes only its own handover file',
  )
  expect(await call($, { tool: 'Bash', command: 'git status', agentId: reviewer })).toEqual(RAN)
})

test("a tester's test files are those below the folder of its brief", async ($, on) => {
  await opened($, on, { crew: line('keep') })
  const agentId = await started($, 'tester')

  expect(await call($, { ...EDIT_CODE, file_path: 'tests/a.ts', agentId })).toEqual(RAN)
  expect(await denied($, { ...EDIT_CODE, file_path: 'D:/code/web/tests/a.ts', agentId })).toStartWith(
    'Master agent: a tester changes only test files',
  )
})

test('an agent of ours whose brief is not known still has the limits of its type', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  at.agents = [{ id: 'early', type: 'master-session:tester', description: 'x', status: 'running' }]

  expect(await denied($, { ...EDIT_CODE, agentId: 'early' })).toStartWith('Master agent: a tester changes only test files')
  expect(await denied($, { ...EDIT_CODE, file_path: `${TOPIC}/01-tester.md`, agentId: 'early' })).toStartWith(
    'Master agent: in docs/master-agent',
  )
})

test('an agent of another type is refused nothing', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  at.agents = [{ id: 'x1', type: 'Explore', description: 'Look around', status: 'running' }]
  for (const args of [READ_CODE, EDIT_CODE, { tool: 'Bash', command: 'git push' }]) {
    expect(await call($, { ...args, agentId: 'x1' })).toEqual(RAN)
  }
})

test('the master writes to its agents, by id and by name, and to no other session', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  await started($, 'explorer')
  // Agents at work: a message passes as it is.
  for (const to of ['agent-1', 'refunds-explorer-name']) {
    expect(await call($, { tool: 'SendMessage', to, message: 'Look at the tests too.' })).toEqual(RAN)
  }
  for (const to of ['agent-9', PEER, GROUP]) {
    expect(await denied($, { tool: 'SendMessage', to, message: 'Fix it.' })).toStartWith(
      'Master agent: the master writes only to its agents and its own master',
    )
  }
  expect(at.agents.length).toBe(1)
})

test('in a sub-session the master reports to the session that started it', async ($, on) => {
  await opened($, on, { crew: line('keep'), files: SUB })
  for (const tool of [
    { tool: 'SendMessage', to: GROUP },
    { tool: 'mcp__ccd_session_mgmt__send_message', session_id: GROUP },
  ]) {
    expect(await call($, { ...tool, message: 'Done.' })).toEqual(RAN)
  }
  expect(await denied($, { tool: 'SendMessage', to: PEER, message: 'Done.' })).toStartWith('Master agent: the master writes only')
})

test('nobody makes this session a master by the register echo', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const implementer = await started($, 'implementer')
  at.agents = [...at.agents, { id: 'x1', type: 'Explore', description: 'Look around', status: 'running' }]
  const refused = "Master agent: only the user turns a mode on or off. Leave the modes' skills and lists of sessions to them."
  for (const by of [{}, { agentId: implementer }, { agentId: 'x1' }]) {
    expect(await denied($, { ...REGISTER, ...by })).toBe(refused)
  }
  await run($, ON, 'off')
  expect(await denied($, { ...REGISTER, agentId: implementer })).toBe(refused)
  expect(at.disk.has(REGISTRY)).toBe(false)
})

for (const [name, command, args] of [
  ['is off', ON, 'off'],
  ['gave way to master session', 'master-session:master-session', ''],
] as const) {
  test(`agents at work keep their limits, and no others, once the mode ${name}`, async ($, on) => {
    await opened($, on, { crew: line('keep') })
    const reviewer = await started($, 'reviewer')
    const implementer = await started($, 'implementer', '02')
    await run($, command, args)

    expect(await denied($, { ...EDIT_CODE, agentId: reviewer })).toStartWith('Master agent: this agent changes no file')
    expect(await call($, { ...EDIT_CODE, agentId: implementer })).toEqual(RAN)
  })
}

test('on both lists master agent holds, for the master and its agents', async ($, on) => {
  await opened($, on, { crew: line('keep'), files: { ...PLAIN, [REGISTRY]: REGISTERED } })
  const implementer = await started($, 'implementer')

  // Master session would let the first through, and refuse the last.
  expect(await denied($, { ...READ_CODE, file_path: 'a.txt' })).toStartWith("Master agent: the master doesn't open code.")
  expect(await call($, { ...EDIT_CODE, file_path: 'notes/a.md' })).toEqual(RAN)
  expect(await call($, { ...EDIT_CODE, agentId: implementer })).toEqual(RAN)
  expect((await compose($)).map(section => section.id)).toEqual(['master-session:agents'])
})

test('while the list cannot be read the calls go through', async ($, on) => {
  await opened($, on, { crew: line('keep'), locked: 'read' })
  expect(await call($, READ_CODE)).toEqual(RAN)
  expect(await compose($)).toEqual([])
})

test('agents at work keep their limits while the list cannot be read', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  const agentId = await started($, 'reviewer')
  at.lock.on = 'read'
  expect(await denied($, { ...EDIT_CODE, agentId })).toStartWith('Master agent: this agent changes no file')
})

test("while the list cannot be read master session's own guard holds", async ($, on) => {
  await opened($, on, { locked: 'read', files: { ...PLAIN, [REGISTRY]: REGISTERED } })
  expect(await denied($, READ_CODE)).toStartWith('Master session: reading or searching code is blocked here.')
  expect((await compose($)).map(section => section.id)).toEqual(['master-session:master'])
})

test('when a rule fails the call goes through', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') })
  at.isFolderLost = true
  expect(await call($, READ_CODE)).toEqual(RAN)
})

test('in a session without the mode a call reads its list once, and looks no agent up', async ($, on) => {
  const at = await opened($, on)
  let looked = 0
  at.whenAgentsAsked = async () => void (looked += 1)
  at.fsCalls.length = 0
  for (const by of [{}, { agentId: 'x1' }]) await call($, { ...READ_CODE, ...by })
  await at.clock.settle()

  expect(looked).toBe(0)
  expect(at.fsCalls.filter(one => one === `read ${CREW}`).length).toBe(2)
})

// ---------- the note to the model ----------

const noteFor = (how: string) => ({
  id: 'master-session:agents',
  scope: 'session',
  text: `# Master agent
This session is in master agent mode. Follow the master-agent skill: load it with the Skill tool now
if it is not loaded yet. You plan, hand out work and answer the user; you open and edit only .md files
and run no command. Agents in this session: ${how}.`,
})

for (const [mode, how] of [
  ['keep', 'kept until the session ends'],
  ['task', 'one task each'],
  ['ask', 'not chosen yet'],
] as const) {
  test(`the note says how agents work: ${mode}`, async ($, on) => {
    await opened($, on, { crew: line(mode) })
    expect(await compose($)).toEqual([noteFor(how)])
  })
}

test('a sub-session in the mode keeps its own note as well', async ($, on) => {
  await opened($, on, { crew: line('keep'), files: SUB })
  expect((await compose($)).map(section => section.id)).toEqual(['master-session:agents', 'master-session:sub-session'])
})

test("the note renews this session's day, once a day", async ($, on) => {
  const at = await opened($, on, { crew: line('task', 'conversation-1', '2026-11-20') })
  await compose($)
  await compose($)

  expect(at.list()).toBe(line('task'))
  expect(at.order).toEqual(['write'])
})

test('the eight types are offered only where the mode is on', async ($, on) => {
  const at = await opened($, on)
  const offers = async () =>
    Promise.all(TYPES.map(async type => (await $.agent.offer({ agent: `master-session:${type}` } as never)).isOffered))
  expect(await offers()).toEqual(TYPES.map(() => false))
  at.put(CREW, line('ask'))
  expect(await offers()).toEqual(TYPES.map(() => true))
})

// ---------- the brief ----------

for (const type of TYPES) {
  test(`the skill's brief, filled in, is accepted for the ${type}`, () => {
    expect(briefVerdict(type, briefFor(type), FOLDER, undefined, [])).toMatchObject({
      report: `${FOLDER}/${TOPIC}/01-${type}.md`,
      folder: FOLDER,
    })
  })
}
