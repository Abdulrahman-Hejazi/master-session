// Master agent as a session meets it: the commands, the guard and the note,
// through the whole plugin.
import { expect, mock, test } from 'claude-code/testing'

import { briefVerdict } from '../hooks/crew-brief'
import { TYPES } from '../hooks/crew-guard'
import type { AgentType } from '../types'
import { forgetfulState } from './crew-clear'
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
  const state = forgetfulState(on)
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
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  const at = world(on, { files })
  if (crew !== null) at.put(CREW, crew)
  await $.session.start({ cwd: FOLDER, surface: 'desktop', isInteractive: true })
  await at.clock.advance(2_000)

  return Object.assign(at, { state, user, lock, commands, order, list: () => at.disk.get(CREW)?.text })
}
type World = Awaited<ReturnType<typeof opened>>

const call = ($: Engine, args: Record<string, unknown>) => $.tool.call(args as Parameters<typeof $.tool.call>[0])
const denied = async ($: Engine, args: Record<string, unknown>) => (await call($, args)).deny
const answerOf = ($: Engine, command: string, args = '') =>
  $.command.run({ command, args } as Parameters<typeof $.command.run>[0])
const run = async ($: Engine, command: string, args = '') => (await answerOf($, command, args)).text
const compose = async ($: Engine, tools: string[] = [], traits: 'teammate'[] = []) =>
  (
    await $.prompt.compose({
      model: 'claude-opus-5-5',
      promptModel: 'claude-opus-5-5',
      surfaces: ['desktop'],
      tools,
      outputStyle: null,
      traits,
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

// ---------- a /clear ----------

/** What the engine raises for a /clear, and what the model is told as the new conversation starts. */
async function clearTo($: Engine, at: World, id: string) {
  const sessionId = at.session.id
  at.session.id = id
  await $.session.end({ reason: 'clear', sessionId, resume: { sessionId } } as never)
  at.state.empty()
  const started = await $.classic.SessionStart({ source: 'clear' })

  return started.additionalContext ?? []
}
const offered = async ($: Engine) => (await $.agent.offer({ agent: 'master-session:explorer' } as never)).isOffered
const MASTER_HELD = "Master agent: the master doesn't open code."
/** A terminal has no record of the app's; the app writes one a moment late. */
const NO_RECORD = { [`${PROJECT}/conversation-1.jsonl`]: prompt('Hello') }
const AFTER_CLEAR = [['in a terminal', NO_RECORD], ['in the app, whose record comes late', PLAIN]] as const

for (const [where, files] of AFTER_CLEAR) {
  test(`after a /clear ${where} the mode goes on at once, and how agents work with it`, async ($, on) => {
    const at = await opened($, on, { crew: line('task') + OTHERS, files })
    await clearTo($, at, 'conversation-2')

    expect(at.list()).toBe(line('task') + line('task', 'conversation-2') + OTHERS)
    expect(await denied($, READ_CODE)).toStartWith(MASTER_HELD)
    expect((await compose($)).map(section => section.id)).toEqual(['master-session:agents'])
    expect(await offered($)).toBe(true)
    expect(at.order).toEqual(['write'])
  })

  test(`off right after a /clear ${where} ends the mode for good`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep') + OTHERS, files })
    await clearTo($, at, 'conversation-2')
    await run($, ON, 'off')
    expect(at.list()).toBe(OTHERS)

    at.put(`${RECORDS}/${APP}.json`, record(['conversation-1', 'conversation-2'], 'scratch'))
    await at.clock.advance(61_000)
    expect(await compose($)).toEqual([])
    expect(await call($, READ_CODE)).toEqual(RAN)
    expect(await offered($)).toBe(false)
    await clearTo($, at, 'conversation-3')
    expect(await call($, READ_CODE)).toEqual(RAN)
    expect(at.list()).toBe(OTHERS)
  })

  test(`a second /clear ${where} keeps the mode, and off then takes off all three`, async ($, on) => {
    const at = await opened($, on, { crew: line('keep') + OTHERS, files })
    await clearTo($, at, 'conversation-2')
    await clearTo($, at, 'conversation-3')
    expect(await denied($, READ_CODE)).toStartWith(MASTER_HELD)
    expect(at.list()).toBe(line('keep') + line('keep', 'conversation-2') + line('keep', 'conversation-3') + OTHERS)

    await run($, ON, 'off')
    expect(at.list()).toBe(OTHERS)
  })
}

test('off just before a /clear ends the mode for the new conversation too', async ($, on) => {
  const at = await opened($, on, { crew: line('keep') + OTHERS, files: NO_RECORD })
  await run($, ON, 'off')
  await clearTo($, at, 'conversation-2')

  expect(at.list()).toBe(OTHERS)
  expect(await call($, READ_CODE)).toEqual(RAN)
})

test('a /clear is followed without the word that the old conversation ended', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: NO_RECORD })
  at.session.id = 'conversation-2'
  // The pane may look before the event comes.
  await at.clock.advance(1_000)
  await $.classic.SessionStart({ source: 'clear' })
  // The engine may raise it twice.
  await $.classic.SessionStart({ source: 'clear' })

  expect(at.list()).toBe(line('keep') + line('keep', 'conversation-2'))
  expect(at.order).toEqual(['write'])
})

for (const locked of ['read', 'write'] as const) {
  test(`a list that fails to ${locked} at the /clear is set right with the next prompt`, async ($, on) => {
    const at = await opened($, on, { crew: line('task'), files: NO_RECORD })
    at.lock.on = locked
    await clearTo($, at, 'conversation-2')
    // As it was last, while the list can't be read.
    expect(await offered($)).toBe(true)
    at.lock.on = undefined
    expect(await denied($, READ_CODE)).toStartWith(MASTER_HELD)
    await compose($)
    expect(at.list()).toBe(line('task') + line('task', 'conversation-2'))
  })
}

test('the mode goes on when the new conversation is asked about before the end of the old one is told', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: NO_RECORD })
  const sessionId = at.session.id
  at.session.id = 'conversation-2'
  await offered($)
  await $.session.end({ reason: 'clear', sessionId, resume: { sessionId } } as never)
  at.state.empty()
  expect((await $.classic.SessionStart({ source: 'clear' })).additionalContext).toEqual([KEPT])
  expect(at.list()).toBe(line('keep') + line('keep', 'conversation-2'))
})

test('an agent at work during a /clear may write its handover file, and nothing else', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: NO_RECORD })
  const agentId = await started($, 'explorer')
  const writeTo = (name: string) =>
    denied($, { tool: 'Write', file_path: `${TOPIC}/${name}`, content: 'x', agentId })
  expect(await writeTo('01-explorer.md')).toBe(undefined)
  await clearTo($, at, 'conversation-2')
  expect(await writeTo('01-explorer.md')).toBe(undefined)
  expect(await writeTo('02-explorer.md')).toStartWith('Master agent: ')
})

test('the types are offered by the list, not by what was known before', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: NO_RECORD })
  await clearTo($, at, 'conversation-2')
  // Another window turned the mode off.
  at.put(CREW, OTHERS)
  expect(await offered($)).toBe(false)
})

test('a resume of the earlier conversation is in the mode as that one was', async ($, on) => {
  const at = await opened($, on, { crew: line('keep'), files: NO_RECORD })
  await clearTo($, at, 'conversation-2')
  await run($, 'agent-mode', 'task')
  const resumeTo = async (id: string) => {
    const sessionId = at.session.id
    at.session.id = id
    await $.session.end({ reason: 'resume', sessionId, resume: { sessionId } } as never)
    at.state.empty()
    await $.classic.SessionStart({ source: 'resume' })
  }
  await resumeTo('conversation-1')
  expect(await denied($, READ_CODE)).toStartWith(MASTER_HELD)
  // A conversation that never was in the mode isn't, wherever the resume came from.
  await resumeTo('conversation-9')
  expect(await call($, READ_CODE)).toEqual(RAN)
  expect(at.list()).toBe(line('keep') + line('task', 'conversation-2'))
})

for (const [who, files] of [
  ['an ordinary session', PLAIN],
  ['a registered master', { ...PLAIN, [REGISTRY]: REGISTERED }],
] as const) {
  test(`a /clear in ${who} writes nothing, says nothing and reads the list as ever`, async ($, on) => {
    const at = await opened($, on, { crew: OTHERS, files })
    at.fsCalls.length = 0
    expect(await clearTo($, at, 'conversation-2')).toEqual([])
    await at.clock.advance(60_000)

    expect(at.order).toEqual([])
    expect(at.list()).toBe(OTHERS)
    expect(at.fsCalls.filter(one => one === `read ${CREW}`)).toHaveLength(1)
  })
}

test('two sessions that write the list at once lose no entry', async ($, on) => {
  const versions = { now: 1, tries: 0 }
  on('fs.stat', { path: /master-agents\.txt$/ }, () => ({
    value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false, version: versions.now },
  }))
  on('fs.write', { path: /master-agents\.txt$/ }, async (_, e, next) => {
    versions.tries += 1
    // Another session's entry lands between this one's look and its write.
    if (versions.tries === 1) {
      at.put(CREW, line('keep') + OTHERS)
      versions.now += 1
    }
    if (e.ifVersion !== versions.now) return { value: { isSet: false, version: versions.now } } as never
    await next(e)
    versions.now += 1
    return { value: { isSet: true, version: versions.now } } as never
  })
  const at = await opened($, on, { crew: line('keep'), files: NO_RECORD })
  await clearTo($, at, 'conversation-2')

  expect(versions.tries).toBe(2)
  expect(at.list()).toBe(line('keep') + line('keep', 'conversation-2') + OTHERS)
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

// ---------- what the model is told in the conversation ----------

const KEPT = 'Master agent: agents in this session are kept. Each one stays and remembers its work until the session ends, but a reviewer always starts fresh.'
const ONE_TASK = 'Master agent: agents in this session do one task each. One that has reported is gone: start a new one for the next task.'
const NOT_CHOSEN_YET = "Master agent: the user hasn't chosen yet how agents work in this session. The box comes again when the next agent starts."
const ENDED = 'Master agent is off in this session now. The note about it in the system prompt no longer holds.'
const HOLDS_AGAIN = 'Master session is on in its place. A note about master session in the system prompt holds, whatever was said before.'
const REPLACED = 'Master agent is on in place of master session. The note about master session in the system prompt no longer holds.'
const toldBy = async ($: Engine, command: string, args = '') => (await answerOf($, command, args)).context ?? []

for (const [pick, was, told] of [
  ['Keep them', '', KEPT],
  ['Per task', '', ONE_TASK],
  ['', '', NOT_CHOSEN_YET],
  ['', line('task'), ONE_TASK],
] as const) {
  test(`turning the mode on tells the model how agents work: "${pick}"${was && ', chosen before'}`, async ($, on) => {
    const at = await opened($, on, { crew: was })
    at.user.pick = pick
    expect(await answerOf($, ON)).toEqual({ text: 'The skill runs.', context: [told] })
  })
}

test('what the skill itself tells the model stays', async ($, on) => {
  on('command.run', { command: ON }, () => ({ text: 'The skill runs.', context: ['From the skill.'] }))
  await opened($, on)
  expect(await toldBy($, ON)).toEqual(['From the skill.', NOT_CHOSEN_YET])
})

for (const [args, pick, was, told] of [
  ['keep', '', 'task', [KEPT]],
  ['task', '', 'ask', [ONE_TASK]],
  ['', 'Per task', 'keep', [ONE_TASK]],
  ['keep', '', 'keep', undefined],
  ['', 'Keep them', 'keep', undefined],
  ['', '', 'ask', undefined],
  ['forever', '', 'keep', undefined],
] as const) {
  test(`/agent-mode "${args}" with ${was} on and "${pick}" picked tells the model ${told ? 'the change' : 'nothing'}`, async ($, on) => {
    const at = await opened($, on, { crew: line(was) })
    at.user.pick = pick
    // Its text is for the person alone, so that the model hears a change once.
    expect(await answerOf($, 'agent-mode', args)).toMatchObject({ isTextDisplayOnly: true })
    at.put(CREW, line(was))
    expect((await answerOf($, 'agent-mode', args)).context).toEqual(told && [...told])
  })
}

test('a mode that ends is told to the model, once', async ($, on) => {
  await opened($, on, { crew: line('keep') })
  expect(await toldBy($, ON, 'off')).toEqual([ENDED])
  expect(await answerOf($, ON, 'off')).toEqual({
    text: 'Master agent is off here. Agents still at work finish their task within their limits.',
  })
  expect(await toldBy($, 'agent-mode', 'keep')).toEqual([])
})

for (const command of ['master-session:master-session', 'master-session']) {
  test(`/${command} tells the model that master agent ended, only when it was on`, async ($, on) => {
    await opened($, on, { crew: line('keep') })
    expect(await answerOf($, command)).toEqual({ text: 'The skill runs.', context: [ENDED, HOLDS_AGAIN] })
    expect(await answerOf($, command)).toEqual({ text: 'The skill runs.' })
  })
}

test('from master session to master agent and back, the model is told which note holds', async ($, on) => {
  await opened($, on, { files: { ...PLAIN, [REGISTRY]: REGISTERED } })
  const SESSION = 'master-session:master-session'
  expect(await answerOf($, SESSION)).toEqual({ text: 'The skill runs.' })
  expect(await toldBy($, ON)).toEqual([REPLACED, NOT_CHOSEN_YET])
  expect(await toldBy($, SESSION)).toEqual([ENDED, HOLDS_AGAIN])
  expect(await answerOf($, SESSION)).toEqual({ text: 'The skill runs.' })
})

test('master agent in place of master session is told to the model', async ($, on) => {
  await opened($, on, { files: { ...PLAIN, [REGISTRY]: REGISTERED } })
  expect(await toldBy($, ON)).toEqual([REPLACED, NOT_CHOSEN_YET])
  expect(await toldBy($, ON)).toEqual([NOT_CHOSEN_YET])
})

const rowOf = (text: string) => ({ door: 'note', message: { type: 'user', content: [{ type: 'text', text }] } })

test("the box answered at an agent's start is told to the model, once", async ($, on) => {
  const session = mock.session(on)
  const at = await opened($, on, { crew: line('ask') })
  await expect(started($, 'explorer')).rejects.toThrow()
  expect(session.appended()).toEqual([])

  at.user.pick = 'Per task'
  await started($, 'explorer')
  await started($, 'analyst', '02')
  expect(session.appended()).toMatchObject([rowOf(ONE_TASK)])
  expect(session.appended()).toHaveLength(1)
})

test('the box answered at a message is told to the model', async ($, on) => {
  const session = mock.session(on)
  const at = await opened($, on, { crew: line('keep') })
  const id = await waiting($, at, 'explorer')
  at.put(CREW, line('ask'))
  at.user.pick = 'Keep them'
  await call($, moreWork(id, 'explorer'))
  expect(session.appended()).toMatchObject([rowOf(KEPT)])
  expect(session.appended()).toHaveLength(1)
})

for (const [mode, told] of [['keep', KEPT], ['task', ONE_TASK], ['ask', NOT_CHOSEN_YET]] as const) {
  test(`a new conversation after a /clear is told how agents work: ${mode}`, async ($, on) => {
    const at = await opened($, on, { crew: line(mode), files: NO_RECORD })
    expect(await clearTo($, at, 'conversation-2')).toEqual([told])
  })

  test(`a conversation that was compacted is told again: ${mode}`, async ($, on) => {
    await opened($, on, { crew: line(mode) })
    expect((await $.classic.SessionStart({ source: 'compact' })).additionalContext).toEqual([told])
  })
}

test('an agent that is compacted is told nothing of it', async ($, on) => {
  await opened($, on, { crew: line('keep') })
  expect(await $.classic.SessionStart({ source: 'compact', agent_id: 'agent-1' } as never)).toEqual({})
})

test('a session outside the mode is told nothing when it is compacted', async ($, on) => {
  await opened($, on, { crew: OTHERS })
  expect(await $.classic.SessionStart({ source: 'compact' })).toEqual({})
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

const NOTE = {
  id: 'master-session:agents',
  scope: 'session',
  text: `# Master agent
This session is in master agent mode. Follow the master-agent skill: load it with the Skill tool now
if it is not loaded yet. You plan, hand out work and answer the user; you open and edit only .md files
and run no command. The conversation says how agents work here, and when that changes or the mode ends:
the newest message about it holds.`,
}

// Once sent, the prompt of a conversation stays as it is, so nothing that changes is in it.
for (const mode of ['keep', 'task', 'ask']) {
  test(`the note is the same however agents work: ${mode}`, async ($, on) => {
    await opened($, on, { crew: line(mode) })
    expect(await compose($)).toEqual([NOTE])
  })
}

test("the master's note goes to no agent", async ($, on) => {
  await opened($, on, { crew: line('keep'), files: SUB })
  const own = ['master-session:agents', 'master-session:sub-session']
  expect((await compose($, ['Read', 'Agent', 'SendMessage'])).map(section => section.id)).toEqual(own)
  // An agent of ours can start none, and a teammate is given its lead's prompt.
  expect(await compose($, ['Read', 'Bash'])).toEqual([])
  expect(await compose($, ['Read', 'Agent'], ['teammate'])).toEqual([])
})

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
