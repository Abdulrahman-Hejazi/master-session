import type { AgentInfo, EngineInterface } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { briefVerdict, hookCrew, letGo, memberOf, members, readBrief } from '../hooks/crew'
import { TYPES } from '../hooks/crew-guard'
import { setCrewMode, type CrewMode } from '../hooks/crew-mode'
import type { AgentType, Member } from '../types'
import { HOUR, fakeDisk, slashes, type On } from './world'

const TOPIC = 'docs/master-agent/2026-12-29-refund-bug'
const GONE = 'Master agent: this agent is gone. Start a new one and name the files it should read.'
const NOT_CHOSEN =
  "Master agent: the user hasn't chosen how agents work yet, so no agent starts. The box comes again with the next one. " +
  'If no box can be shown here, the user types /agent-mode keep or /agent-mode task.'

/** A brief in the form the master is given. */
const brief = (report: string, folder = '.') =>
  [
    'Task: fix the refund that is paid twice',
    `Folder: ${folder}`,
    `Read first: ${TOPIC}/01-explorer.md`,
    'Done when: the test passes',
    `Handover file: ${report}`,
  ].join('\n')

type Fields = Record<string, unknown>
type Answer = Record<string, any>
type Next = ((e: Fields) => Promise<Answer>) & { signal: { aborted: boolean } }
type Hook = ($: EngineInterface, e: Fields, next: Next) => Promise<Answer>
type Kept = { value: unknown; version: number }

let hosts = 0

/**
 * The plugin's `register` doesn't call `hookCrew` yet, and the test kit loads
 * nothing but the plugin. So this stands for the engine: it hands the hooks
 * what the engine would, one after the other. The module remembers briefs
 * between tests, so each test gets its own folders and ids.
 */
async function host(on: On, mode: CrewMode | null = 'keep') {
  hosts += 1
  const n = hosts
  const clock = mock.clock(on, { now: Date.parse('2026-12-29T12:00:00Z') + n * HOUR })
  const disk = fakeDisk(clock)
  const cwd = `D:/work${n}/shop`
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: `C:/cfg${n}`, USERPROFILE: 'C:/home' }
  const hooks: { event: string; matcher: Fields; hook: Hook }[] = []
  // Written once, so that nothing of the test before counts: the module remembers its agents too.
  let state: Kept = { value: { shape: 'crew-2', value: [] }, version: 1 }
  const at = {
    clock,
    cwd,
    conversation: `conversation-${n}`,
    a1: `a1-${n}`,
    a2: `a2-${n}`,
    agents: [] as Partial<AgentInfo>[],
    /** What the user picks in the box: '' closes it. */
    pick: '',
    boxes: 0,
    /** How long a box stays open. */
    boxMs: 1,
    listings: 0,
    /** How often the list of sessions was read. */
    reads: 0,
    /** Whether the state is emptied as a conversation ends, as the engine does. */
    isEmptied: true,
    folders: [cwd, `${cwd}/api`],
    /** Whether the call an event belongs to was abandoned: the engine's `next.signal`. */
    signal: { aborted: false },
    /** Runs while a call is under way. */
    during: async (_call: string) => undefined as void,
    /** Calls that fail while this says so: `exists`, `list` and so on. */
    fails: (_call: string) => false,
    path: (report: string) => `${cwd}/${report}`,
    write: (report: string, text = '## Asked\nThe refund.') => disk.put(`${cwd}/${report}`, text),
    remove: (report: string) => disk.remove(`${cwd}/${report}`),
  }
  const asked = (call: string) => {
    if (at.fails(call)) throw new Error('EBUSY')
  }
  /** Every event reads the state as it stood at its first look, but for what it wrote itself. */
  const engine = () => {
    let seen: Kept | undefined
    return {
      clock: { now: async () => clock.now() },
      env: { get: async (name: string) => env[name] },
      session: { id: async () => at.conversation, cwd: async () => cwd },
      fs: {
        list: async (path: string) => disk.list(path),
        read: async (path: string) => {
          if (path.endsWith('master-agents.txt')) at.reads += 1
          asked('read')
          await at.during('read')
          return disk.read(path)
        },
        exists: async (path: string) => {
          asked('exists')
          await at.during('exists')
          return disk.files.has(slashes(path)) || at.folders.includes(slashes(path))
        },
        write: async (path: string, text: string) => {
          asked('write')
          disk.put(slashes(path), text)
        },
      },
      state: {
        get: async () => (seen ??= state),
        set: async (_: unknown, value: unknown, { ifVersion }: { ifVersion?: number } = {}) => {
          asked('state')
          const isSet = ifVersion === undefined || ifVersion === state.version
          if (isSet) state = { value: structuredCloneOf(value), version: state.version + 1 }
          seen = isSet ? state : undefined
          return { isSet, version: state.version }
        },
      },
      agent: {
        list: async () => {
          at.listings += 1
          asked('list')
          await at.during('list')
          return at.agents
        },
      },
      ui: {
        ask: async () => {
          at.boxes += 1
          await clock.sleep(at.boxMs)
          if (!at.pick) throw new Error('no answer (the dialog was dismissed)')
          return at.pick
        },
      },
    } as unknown as EngineInterface
  }
  hookCrew(((event: string, matcher: Fields | Hook, hook?: Hook) => {
    hooks.push(hook ? { event, matcher: matcher as Fields, hook } : { event, matcher: {}, hook: matcher as Hook })
  }) as unknown as On)

  /** Raises an event over the hooks, as the engine does: one that fails is left out. */
  const raise = async (event: string, e: Fields, beneath: (e: Fields) => unknown): Promise<Answer> => {
    const found = hooks.find(
      one => one.event === event && Object.entries(one.matcher).every(([key, value]) => e[key] === value),
    )
    const bottom = async (one: Fields) => (await beneath(one)) as Answer
    if (!found) return bottom(e)
    let last: Promise<Answer> | undefined
    const next = Object.assign((one: Fields) => (last = bottom(one)), { signal: at.signal })
    const answer = await found.hook(engine(), Object.freeze({ ...e }), next).catch(() => last ?? bottom(e))
    // A refusal after `next` has answered fails the hook.
    const isTooLate = last !== undefined && answer.deny !== undefined && (await last).deny === undefined

    return isTooLate ? last! : answer
  }

  const more = {
    raise,
    engine,
    members: () => members(engine()),
    member: async (id: string) => {
      const found = (await members(engine())).find(one => one.id === id)
      if (!found) throw new Error(`no member ${id}`)
      return found
    },
    memberOf: (id: string) => memberOf(engine(), id),
    letGo: () => letGo(engine()),
    mode: (now: CrewMode | null) => setCrewMode(engine(), now),
    /** The Agent call; `began` runs once the agent runs and before the call has answered. */
    spawn: async (over: Fields, id = at.a1, began: () => Promise<unknown> = async () => undefined) => {
      const passed: Fields[] = []
      const answer = await raise(
        'agent.spawn',
        {
          tool_use_id: 'toolu_1',
          subagentType: 'master-session:explorer',
          description: 'refunds',
          prompt: brief(`${TOPIC}/01-explorer.md`),
          background: false,
          fork: false,
          ...over,
        },
        async e => {
          passed.push(e)
          at.agents.push({
            id,
            type: String(e.subagentType),
            description: String(e.description),
            name: `name-${id}`,
            startTime: clock.now(),
          })
          await began()
          return { model: 'claude-opus-5-5', agentId: id }
        },
      )
      return { answer, passed }
    },
    stop: (id = at.a1) =>
      raise('classic.SubagentStop', { agent_id: id, agent_type: 'any', stop_hook_active: false }, () => ({})),
    report: (over: Fields = {}) =>
      raise(
        'agent.report',
        { agentId: at.a1, subagentType: 'master-session:explorer', status: 'completed', text: 'Done.', ...over },
        e => ({ text: e.text, review: 'none' }),
      ),
    send: async (over: Fields, result: () => unknown = () => ({ result: { success: true } })) => {
      const passed: Fields[] = []
      const answer = await raise('tool.call', { tool: 'SendMessage', to: at.a1, message: 'Go on.', ...over }, e => {
        passed.push(e)
        return result()
      })
      return { answer, passed }
    },
    /** A /clear, or a resume of another conversation: the new id stands before the old one's end is told. */
    swap: async (source: 'clear' | 'resume' = 'clear', between: () => Promise<unknown> = async () => undefined) => {
      const sessionId = at.conversation
      at.conversation = `${sessionId}-${source}`
      await raise('session.end', { reason: source, sessionId, resume: { sessionId } }, () => ({ sessionId }))
      if (at.isEmptied) state = { value: undefined, version: 0 }
      await between()
      await raise('classic.SessionStart', { source }, () => ({}))
    },
    clear: () => more.swap('clear'),
    offer: (agent: string) => raise('agent.offer', { agent }, () => ({ isOffered: true })),
    use: (id: string, tokens: number, window = 1000) => {
      at.agents = at.agents.map(one => (one.id === id ? { ...one, tokenCount: tokens, contextWindowSize: window } : one))
    },
  }
  if (mode) await more.mode(mode)

  return Object.assign(at, more)
}

/** State holds plain data: what is stored can't be changed from outside. */
const structuredCloneOf = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

/** A host with one agent at work on `01-<type>.md`. */
async function atWork(on: On, mode: CrewMode = 'keep', type: AgentType = 'explorer') {
  const at = await host(on, mode)
  const report = `${TOPIC}/01-${type}.md`
  await at.spawn({ subagentType: `master-session:${type}`, prompt: brief(report) })

  return { at, report, end: (over: Fields = {}) => at.report({ subagentType: `master-session:${type}`, ...over }) }
}

/** The same, once the agent has handed over its first file. */
async function waitingAgent(on: On) {
  const work = await atWork(on)
  work.at.write(work.report)
  await work.end()

  return work
}

// ---------- briefs ----------

const CWD = 'D:/Code/Shop'
const verdict = (prompt: string, type: AgentType = 'explorer', taken: string[] = [], cwd = CWD) =>
  briefVerdict(type, prompt, cwd, 'C:/Users/Me', taken)
const denied = (answer: object) => ('deny' in answer ? String(answer.deny) : '')
const FORM = 'Handover file: docs/master-agent/<yyyy-mm-dd>-<topic>/<nn>-explorer.md'

for (const [name, prompt, says] of [
  ['without a handover file', 'Folder: .', FORM],
  ['with an empty line for it', `Handover file:\nFolder: .`, FORM],
  ['that names one only in passing', `Folder: .\nRead the Handover file: ${TOPIC}/01-explorer.md`, FORM],
  ['without a folder', `Handover file: ${TOPIC}/01-explorer.md`, 'Folder: <'],
  ['with a folder left empty', `Folder:\nHandover file: ${TOPIC}/01-explorer.md`, 'Folder: <'],
  ['with a file outside docs/master-agent', brief('docs/01-explorer.md'), FORM],
  ['with a file that leaves it by ..', brief(`${TOPIC}/../../01-explorer.md`), FORM],
  ["with a file in another folder's docs/master-agent", brief(`D:/other/${TOPIC}/01-explorer.md`), FORM],
  ['with a file outside a folder for the request', brief('docs/master-agent/01-explorer.md'), FORM],
  ['with a file without a number', brief(`${TOPIC}/explorer.md`), FORM],
  ["with another type's file", brief(`${TOPIC}/01-tester.md`), FORM],
  ['with the number of the plan', brief(`${TOPIC}/00-explorer.md`), FORM],
  ['with two different files', `${brief(`${TOPIC}/01-explorer.md`)}\nHandover file: ${TOPIC}/02-explorer.md`, 'one line'],
  ['with two different folders', `${brief(`${TOPIC}/01-explorer.md`)}\nFolder: api`, 'one line'],
] as const) {
  test(`a brief ${name} is refused, and the reason shows what it needs`, () => {
    const reason = denied(verdict(prompt))

    expect(reason).toMatch(/^Master agent: /)
    expect(reason).toContain(says)
  })
}

for (const taken of [`${CWD}/${TOPIC}/01-explorer.md`, `/d/code/shop/${TOPIC}/01-explorer.md`, `d:\\code\\shop\\${TOPIC.replace(/\//g, '\\')}\\01-EXPLORER.md`]) {
  test(`a file that is taken is refused: ${taken}`, () => {
    expect(denied(verdict(brief(`${TOPIC}/01-explorer.md`), 'explorer', [taken]))).toContain('next number')
  })
}

test('a relative brief is made absolute, and nothing else in it changes', () => {
  const report = `${CWD}/${TOPIC}/02-explorer.md`

  expect(verdict(brief(`${TOPIC}/02-explorer.md`, 'services/Refunds'))).toEqual({
    report,
    folder: `${CWD}/services/Refunds`,
    prompt: brief(report, `${CWD}/services/Refunds`),
  })
})

for (const [folder, absolute] of [
  ['.', CWD],
  ['../api', 'D:/Code/api'],
  ['D:\\Code\\My Shop\\api\\', 'D:/Code/My Shop/api'],
  ['/d/Code/api', 'd:/Code/api'],
  ['~/api', 'C:/Users/Me/api'],
  ["D:/Bob's code", "D:/Bob's code"],
] as const) {
  test(`the folder ${folder} is ${absolute}`, () => {
    expect(verdict(brief(`${TOPIC}/02-explorer.md`, folder))).toMatchObject({ folder: absolute })
  })
}

test("the master's folder may be spelled as Windows does", () => {
  const at = verdict(brief(`${TOPIC}/02-explorer.md`, 'api'), 'explorer', [], 'D:\\Code\\Shop')

  expect(at).toMatchObject({ report: `${CWD}/${TOPIC}/02-explorer.md`, folder: `${CWD}/api` })
})

test('on Linux and on a shared drive paths keep their root', () => {
  expect(verdict(brief(`${TOPIC}/02-explorer.md`, 'api'), 'explorer', [], '/srv/shop')).toMatchObject({
    report: `/srv/shop/${TOPIC}/02-explorer.md`,
    folder: '/srv/shop/api',
  })
  expect(verdict(brief(`${TOPIC}/02-explorer.md`, '\\\\files\\code'))).toMatchObject({ folder: '//files/code' })
})

for (const [folder, report] of [
  ['Folder: `D:/my code`', `Handover file: \`${TOPIC}/03-explorer.md\``],
  ['**Folder:** D:/my code', `**Handover file:** ${TOPIC}/03-explorer.md`],
  ['**Folder: D:/my code**', `- **Handover file**: "${TOPIC}/03-explorer.md"`],
  ['`Folder: D:/my code`', `\`Handover file:\` '${TOPIC}/03-explorer.md' (new)`],
  ['  folder:   D:/my code  ', `> handover file: ${TOPIC}/03-explorer.md\r`],
] as const) {
  test(`marks around a line don't count: ${folder}`, () => {
    const found = verdict(`Do it.\n${folder}\n${report}\nThanks`)

    expect(readBrief(`${folder}\n${report}`)).toEqual({ folder: 'D:/my code', report: `${TOPIC}/03-explorer.md` })
    expect(found).toMatchObject({ folder: 'D:/my code', report: `${CWD}/${TOPIC}/03-explorer.md` })
    expect((found as { prompt: string }).prompt).toBe(
      `Do it.\n${folder}\n${report.replace(TOPIC, `${CWD}/${TOPIC}`)}\nThanks`,
    )
  })
}

test('a brief may repeat its line, and name earlier handover files', () => {
  const report = `${TOPIC}/05-docs-writer.md`
  const prompt = `${brief(report)}\nThe tester's handover file is ${TOPIC}/04-tester.md.\nHandover file: ${report}`

  expect(verdict(prompt, 'docs-writer')).toMatchObject({ report: `${CWD}/${report}` })
})

// ---------- starting ----------

test('while the mode is off nothing is touched', async (_, on) => {
  const at = await host(on, null)
  const { answer, passed } = await at.spawn({ subagentType: 'Explore', prompt: 'Look around.' })

  expect(answer).toEqual({ model: 'claude-opus-5-5', agentId: at.a1 })
  expect(passed).toMatchObject([{ prompt: 'Look around.', background: false }])
  expect(await at.members()).toEqual([])
})

test('a fork the person starts passes in any mode', async (_, on) => {
  for (const mode of [null, 'ask', 'keep', 'task'] as const) {
    const at = await host(on, mode)
    const { passed } = await at.spawn({ tool_use_id: '', fork: true, subagentType: 'fork', prompt: 'And this?' })
    expect(passed).toMatchObject([{ prompt: 'And this?', background: false }])
    expect(at.boxes).toBe(0)
  }
})

for (const [name, over] of [
  ['of another type', { subagentType: 'Explore' }],
  ['that is a fork the model starts', { subagentType: 'fork', fork: true }],
  ["of a workflow", { workflow: { runId: 'wf_1', agentIndex: 1 } }],
  ['from inside an agent', { parentAgentId: 'a0' }],
  ['that would be a teammate, whose end no event tells', { isTeammate: true, name: 'scout' }],
] as const) {
  test(`an agent ${name} is refused`, async (_, on) => {
    const at = await host(on, 'ask')
    const { answer, passed } = await at.spawn(over)

    expect(answer.deny).toMatch(/^Master agent: /)
    expect(passed).toEqual([])
    expect(at.boxes).toBe(0)
  })
}

test('an accepted agent gets the changed brief, runs in the background and is a member', async (_, on) => {
  const at = await host(on)
  const { answer, passed } = await at.spawn({ prompt: brief(`${TOPIC}/01-explorer.md`, 'api') })
  const report = at.path(`${TOPIC}/01-explorer.md`)

  expect(answer).toEqual({ model: 'claude-opus-5-5', agentId: at.a1 })
  expect(passed).toMatchObject([{ prompt: brief(report, `${at.cwd}/api`), background: true }])
  expect(await at.members()).toEqual([
    {
      id: at.a1,
      conversation: at.conversation,
      type: 'explorer',
      task: 'refunds',
      address: `name-${at.a1}`,
      folder: `${at.cwd}/api`,
      report,
      state: 'working',
      isGone: false,
      isMissing: false,
      reminders: 0,
      startedAt: at.clock.now(),
      endedAt: null,
      context: null,
      messages: [{ id: expect.any(String), direction: 'sent', peer: `agent_${at.a1}`, at: at.clock.now() }],
    } satisfies Record<keyof Member, unknown>,
  ])
})

for (const [label, mode] of [['Keep them', 'keep'], ['Per task', 'task']] as const) {
  test(`before the choice the box comes, and with "${label}" the agent starts`, async (_, on) => {
    const at = await host(on, 'ask')
    at.pick = label
    const started = at.spawn({})
    await at.clock.advance(1)

    expect((await started).passed.length).toBe(1)
    expect(at.boxes).toBe(1)
    at.write(`${TOPIC}/01-explorer.md`)
    await at.report()
    expect((await at.member(at.a1)).isGone).toBe(mode === 'task')
  })
}

test('a box that is dismissed starts nothing, and comes again with the next one', async (_, on) => {
  const at = await host(on, 'ask')
  for (const boxes of [1, 2]) {
    const started = at.spawn({})
    await at.clock.advance(1)
    expect(await started).toEqual({ answer: { deny: NOT_CHOSEN }, passed: [] })
    expect(at.boxes).toBe(boxes)
  }
})

test('while the box is open, another agent and a message are refused at once', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.mode('ask')
  at.pick = 'Keep them'
  const asking = 'Master agent: the user is being asked how agents work here.'
  const first = at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.clock.settle()

  // The clock stands still, so these answers waited for nothing.
  const other = brief(`${TOPIC}/03-explorer.md`)
  expect(await at.spawn({ prompt: other }, 'a3')).toEqual({
    answer: { deny: `${asking} Start this one again after the answer.` },
    passed: [],
  })
  expect(await at.send({ message: other })).toEqual({
    answer: { deny: `${asking} Send this again after the answer.` },
    passed: [],
  })
  await at.clock.advance(1)
  expect((await first).passed.length).toBe(1)
  expect(at.boxes).toBe(1)
  expect((await at.spawn({ prompt: other }, 'a3')).passed.length).toBe(1)
})

test('two agents started at once bring one box, one start and one refusal', async (_, on) => {
  const at = await host(on, 'ask')
  at.pick = 'Keep them'
  const both = [at.spawn({}), at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)]
  await at.clock.advance(1)

  expect((await Promise.all(both)).map(one => one.passed.length)).toEqual([1, 0])
  expect(at.boxes).toBe(1)
  expect((await at.members()).map(one => one.id)).toEqual([at.a1])
})

test('a box whose call was abandoned is not waited for', async (_, on) => {
  const at = await host(on, 'ask')
  at.boxMs = HOUR
  const signal = at.signal
  void at.spawn({}).catch(() => undefined)
  await at.clock.settle()
  signal.aborted = true
  Object.assign(at, { signal: { aborted: false }, boxMs: 1, pick: 'Keep them' })
  const next = at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.clock.advance(1)

  expect((await next).passed.length).toBe(1)
  expect(at.boxes).toBe(2)
})

for (const call of ['write', 'read']) {
  test(`a choice is no choice when the list fails at its ${call}, and the refusal says why`, async (_, on) => {
    const at = await host(on, 'ask')
    at.pick = 'Keep them'
    const started = at.spawn({})
    await at.clock.settle()
    at.fails = one => one === call || (call === 'read' && one === 'exists')
    await at.clock.advance(1)

    const { answer, passed } = await started
    expect(answer.deny).toMatch(/^Master agent: .*EBUSY/)
    expect(passed).toEqual([])
  })
}

test('choosing "Per task" in that box lets go of the agents that wait', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.mode('ask')
  at.pick = 'Per task'
  const started = at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.clock.advance(1)
  await started

  expect((await at.member(at.a1)).isGone).toBe(true)
})

test('a handover file that is on disk already is refused', async (_, on) => {
  const at = await host(on)
  at.write(`${TOPIC}/01-explorer.md`, '')
  const { answer, passed } = await at.spawn({})

  expect(answer.deny).toContain('next number')
  expect(passed).toEqual([])
  at.remove(`${TOPIC}/01-explorer.md`)
  expect((await at.spawn({})).passed.length).toBe(1)
})

test('a folder that does not exist is refused by its name', async (_, on) => {
  const at = await host(on)
  const prompt = brief(`${TOPIC}/01-explorer.md`, `${at.cwd} (the whole repository)`)
  const { answer, passed } = await at.spawn({ prompt })

  expect(answer.deny).toMatch(/^Master agent: /)
  expect(answer.deny).toContain(`${at.cwd} (the whole repository)`)
  expect(passed).toEqual([])
  expect((await at.spawn({})).passed.length).toBe(1)
})

test("another member's handover file is refused, however it is spelled", async (_, on) => {
  const { at } = await atWork(on)
  const spelled = at.path(`${TOPIC}/01-explorer.md`).toUpperCase().replace(/\//g, '\\').replace('.MD', '.md')

  expect((await at.spawn({ prompt: brief(spelled) }, at.a2)).answer.deny).toContain('next number')
})

test('of two briefs judged at once that name one file, the second is refused', async (_, on) => {
  const at = await host(on)
  const both = await Promise.all([at.spawn({}), at.spawn({}, at.a2)])

  expect(both.map(one => one.passed.length)).toEqual([1, 0])
  expect(both[1]?.answer.deny).toContain('next number')
})

for (const [name, beneath] of [
  ['is denied beneath', async () => ({ deny: 'no' })],
  ['starts nothing', async () => ({ model: 'x' })],
  [
    'fails',
    async () => {
      throw new Error('no model')
    },
  ],
] as const) {
  test(`a file is free again when the start ${name}`, async (_, on) => {
    const at = await host(on)
    const e = { subagentType: 'master-session:explorer', description: 'refunds', prompt: brief(`${TOPIC}/01-explorer.md`) }
    await at.raise('agent.spawn', { tool_use_id: 't', background: false, fork: false, ...e }, beneath).catch(() => undefined)

    expect(await at.members()).toEqual([])
    expect((await at.spawn({})).passed.length).toBe(1)
  })
}

test('when whether the file exists cannot be told, the agent starts', async (_, on) => {
  const at = await host(on)
  at.fails = call => call === 'exists'

  expect((await at.spawn({})).passed.length).toBe(1)
})

// ---------- who an agent is ----------

test('a member is known with its file before its start has answered', async (_, on) => {
  const at = await host(on)
  const seen: unknown[] = []
  await at.spawn({}, at.a1, async () => {
    const [first, second] = await Promise.all([at.memberOf(at.a1), at.memberOf(at.a1)])
    seen.push(first, second, await at.memberOf(at.a1))
  })

  const known = { type: 'explorer', member: { id: at.a1, report: at.path(`${TOPIC}/01-explorer.md`), state: 'working' } }
  expect(seen).toMatchObject([known, known, known])
  expect((await at.members()).length).toBe(1)
})

test('of two that start at once, each one is known by its own task', async (_, on) => {
  const at = await host(on)
  const seen: unknown[] = []
  let goOn = () => undefined as void
  const isTwo = new Promise<void>(resolve => (goOn = resolve))
  await Promise.all([
    at.spawn({}, at.a1, () => isTwo),
    at.spawn({ description: 'invoices', prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2, async () => {
      seen.push(await at.memberOf(at.a2), await at.memberOf(at.a1))
      goOn()
    }),
  ])

  expect(seen).toMatchObject([
    { member: { report: at.path(`${TOPIC}/02-explorer.md`) } },
    { member: { report: at.path(`${TOPIC}/01-explorer.md`) } },
  ])
  expect((await at.members()).length).toBe(2)
})

test('two that start at once with the same words are not taken for each other', async (_, on) => {
  const at = await host(on)
  const seen: unknown[] = []
  let goOn = () => undefined as void
  const isAsked = new Promise<void>(resolve => (goOn = resolve))
  const second = at.path(`${TOPIC}/02-explorer.md`)
  const first = at.spawn({}, at.a1, async () => {
    await at.clock.settle()
    seen.push(await at.memberOf(at.a1))
    goOn()
    await at.clock.settle()
    // The other one is known by now.
    seen.push(await at.memberOf(at.a1))
  })
  await Promise.all([first, at.spawn({ prompt: brief(second) }, at.a2, () => isAsked)])

  expect(seen).toMatchObject([{ type: 'explorer' }, { member: { report: at.path(`${TOPIC}/01-explorer.md`) } }])
  expect(seen[0]).toEqual({ type: 'explorer' })
  expect((await at.memberOf(at.a2))?.member?.report).toBe(second)
})

test('a member that cannot be written down is known all the same', async (_, on) => {
  const at = await host(on)
  at.fails = call => call === 'state'

  expect((await at.spawn({})).answer.agentId).toBe(at.a1)
  expect(await at.memberOf(at.a1)).toMatchObject({ member: { report: at.path(`${TOPIC}/01-explorer.md`) } })
})

for (const [name, description, isOld] of [
  ['with another task', 'invoices', false],
  ['that ran before the brief was accepted', 'refunds', true],
] as const) {
  test(`an agent nobody noted, ${name}, is not taken for one that starts`, async (_, on) => {
    const at = await host(on)
    const startTime = at.clock.now() - (isOld ? 1 : 0)
    const stranger = { id: `x-${at.cwd}`, type: 'master-session:explorer', description, startTime }
    if (isOld) at.agents.push(stranger)
    await at.spawn({}, at.a1, async () => {
      if (!isOld) at.agents.push(stranger)
      expect(await at.stop(stranger.id)).toEqual({})
      expect(await at.memberOf(stranger.id)).toEqual({ type: 'explorer' })
    })

    expect((await at.members()).map(one => one.id)).toEqual([at.a1])
  })
}

test('an agent whose events come at once is known to each of them', async (_, on) => {
  const at = await host(on)
  await at.spawn({}, at.a1, async () => {
    // The first one still looks while the next two note the agent and find it noted.
    at.during = async () => {
      at.during = async () => undefined
      await at.memberOf(at.a1)
      await at.memberOf(at.a1)
    }
    expect((await at.memberOf(at.a1))?.member?.id).toBe(at.a1)
  })
})

test('an agent taken for the one that starts is put right by the answer', async (_, on) => {
  const at = await host(on)
  const wrong = { id: `x-${at.cwd}`, type: 'master-session:explorer', description: 'refunds' }
  const report = at.path(`${TOPIC}/01-explorer.md`)
  const e = { tool_use_id: 't', background: false, fork: false, subagentType: wrong.type, description: 'refunds' }
  const start = (answer: Answer) =>
    at.raise('agent.spawn', { ...e, prompt: brief(report) }, async () => {
      at.agents = [wrong]
      for (const _ of ['noted', 'found']) expect((await at.memberOf(wrong.id))?.member?.report).toBe(report)
      return answer
    })

  await start({ deny: 'no' })
  expect(await at.members()).toEqual([])
  at.agents = []
  await start({ model: 'm', agentId: at.a1 })
  expect(await at.members()).toMatchObject([{ id: at.a1, report }])
  expect(await at.memberOf(wrong.id)).toEqual({ type: 'explorer' })
})

test('an agent of another type is nobody, and is looked up once', async (_, on) => {
  const at = await host(on)
  at.agents = [{ id: `other-${at.cwd}`, type: 'Explore', description: 'refunds' }]

  expect(await at.memberOf(`other-${at.cwd}`)).toBe(null)
  expect(await at.memberOf(`other-${at.cwd}`)).toBe(null)
  expect(at.listings).toBe(1)
})

test('an agent of our type that no brief is known for has its type alone', async (_, on) => {
  const at = await host(on)
  at.agents = [{ id: `lost-${at.cwd}`, type: 'master-session:tester', description: 'refunds' }]

  expect(await at.memberOf(`lost-${at.cwd}`)).toEqual({ type: 'tester' })
  expect(await at.memberOf('nobody')).toBe(null)
  at.fails = call => call === 'list'
  expect(await at.memberOf('nobody')).toBe(null)
})

// ---------- ending ----------

const REMINDER = (path: string) =>
  `Write your handover file first: ${path}. It needs these parts: Asked, Done or found, Proof, Open questions, Next.`
const MISSING = (path: string) => `No handover file: ${path} is missing. Tell the user what is missing.`

for (const [name, text] of [['missing', null], ['empty', '\n']] as const) {
  test(`an agent whose file is ${name} is held twice, and then ends`, async (_, on) => {
    const { at, report } = await atWork(on)
    if (text !== null) at.write(report, text)

    expect(await at.stop()).toEqual({ block: REMINDER(at.path(report)) })
    expect(await at.stop()).toEqual({ block: REMINDER(at.path(report)) })
    expect((await at.member(at.a1)).isMissing).toBe(false)
    expect(await at.stop()).toEqual({})
    expect(await at.member(at.a1)).toMatchObject({ isMissing: true, reminders: 2 })
    expect(await at.stop()).toEqual({})
  })
}

test('an agent whose file is there ends at once', async (_, on) => {
  const { at, report } = await atWork(on)
  at.write(report)

  expect(await at.stop()).toEqual({})
  expect((await at.member(at.a1)).reminders).toBe(0)
})

test('an agent that writes its file after a reminder ends well', async (_, on) => {
  const { at, report } = await atWork(on)
  await at.stop()
  at.write(report)

  expect(await at.stop()).toEqual({})
  expect((await at.report()).text).toBe('Done.')
  expect(await at.member(at.a1)).toMatchObject({ isMissing: false, state: 'idle' })
})

test('an agent that is no member is never held, and asks nothing where there are none', async (_, on) => {
  const off = await host(on, null)
  off.agents = [{ id: 'b1', type: 'Explore' }]
  expect(await off.stop('b1')).toEqual({})
  expect(off.listings).toBe(0)

  const { at } = await atWork(on)
  at.agents.push({ id: `b1-${at.cwd}`, type: 'Explore', description: 'refunds' })
  expect(await at.stop(`b1-${at.cwd}`)).toEqual({})
})

test("another plugin's hold stands, and is no reminder", async (_, on) => {
  const { at } = await atWork(on)
  const e = { agent_id: at.a1, agent_type: 'any', stop_hook_active: false }

  expect(await at.raise('classic.SubagentStop', e, () => ({ block: 'Not yet.' }))).toEqual({ block: 'Not yet.' })
  expect((await at.member(at.a1)).reminders).toBe(0)
})

for (const isCleared of [false, true]) {
  test(`an agent that ended ${isCleared ? 'and was left out ' : ''}meanwhile is not held`, async (_, on) => {
    const { at } = await atWork(on)
    at.during = async () => {
      at.during = async () => undefined
      await at.report()
      if (isCleared) await at.clear()
    }

    expect(await at.stop()).toEqual({})
  })
}

for (const call of ['exists', 'read', 'state']) {
  test(`an agent is not held when ${call} fails`, async (_, on) => {
    const { at, report } = await atWork(on)
    if (call === 'read') at.write(report, '')
    at.fails = one => one === call

    expect(await at.stop()).toEqual({})
  })
}

test('a kept agent that is done waits for more, and its use of memory is kept', async (_, on) => {
  const { at, report, end } = await atWork(on)
  at.write(report)
  at.use(at.a1, 699)
  await at.clock.advance(5000)

  expect(await end()).toEqual({ text: 'Done.', review: 'none' })
  expect(await at.member(at.a1)).toMatchObject({
    state: 'idle',
    isGone: false,
    isMissing: false,
    endedAt: at.clock.now(),
    context: { tokens: 699, window: 1000, percent: 69 },
    messages: [{ direction: 'sent' }, { direction: 'received', peer: `agent_${at.a1}`, at: at.clock.now() }],
  })
})

for (const [name, mode, type, status, state] of [
  ['with one task each', 'task', 'explorer', 'completed', 'idle'],
  ['that is a reviewer', 'keep', 'reviewer', 'completed', 'idle'],
  ['that failed', 'keep', 'explorer', 'failed', 'failed'],
  ['that was stopped', 'keep', 'explorer', 'stopped', 'idle'],
] as const) {
  test(`an agent ${name} is gone once it ends`, async (_, on) => {
    const { at, report, end } = await atWork(on, mode, type)
    expect((await at.member(at.a1)).isGone).toBe(false)
    at.write(report)
    await end({ status })

    expect(await at.member(at.a1)).toMatchObject({ state, isGone: true, isMissing: false })
  })
}

for (const status of ['completed', 'failed', 'stopped']) {
  test(`without its file, the report of an agent that is ${status} says so`, async (_, on) => {
    const { at, report, end } = await atWork(on)
    const note = MISSING(at.path(report))

    expect((await end({ status })).text).toBe(`Done.\n\n${note}`)
    expect((await end({ status, text: '' })).text).toBe(note)
    expect((await at.member(at.a1)).isMissing).toBe(true)
  })
}

test('a report that is not of a member, or was taken by another plugin, stays as it is', async (_, on) => {
  const { at } = await atWork(on)
  const e = { agentId: at.a1, subagentType: 'master-session:explorer', status: 'completed', text: 'Done.' }

  expect(await at.report({ agentId: 'b1', subagentType: 'Explore' })).toEqual({ text: 'Done.', review: 'none' })
  expect(await at.report({ agentId: 'b1' })).toEqual({ text: 'Done.', review: 'none' })
  expect(await at.raise('agent.report', e, () => ({ consumed: 'kept' }))).toEqual({ consumed: 'kept' })
  expect((await at.member(at.a1)).state).toBe('idle')
})

test('the end is marked when neither the file nor the list of agents can be read', async (_, on) => {
  const { at, end } = await atWork(on)
  at.fails = call => call === 'list' || call === 'exists'

  expect((await end()).text).toBe('Done.')
  expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isMissing: false, address: `name-${at.a1}`, context: null })
})

// ---------- more work ----------

test('a message to an agent at work passes as it is', async (_, on) => {
  const { at } = await atWork(on)
  const before = await at.members()

  expect((await at.send({})).passed).toMatchObject([{ message: 'Go on.' }])
  expect(await at.members()).toEqual(before)
})

for (const mode of ['keep', null] as const) {
  test(`an agent at work gets no second brief while the mode is ${mode ?? 'off'}, but messages about its own`, async (_, on) => {
    const { at, report } = await atWork(on)
    await at.mode(mode)
    const own = at.path(report)
    const other = `${TOPIC}/02-explorer.md`

    for (const line of [
      other,
      `\`${at.path(other)}\` (the next one)`,
      other.replace(/\//g, '\\'),
      `${own}, then ${other}`,
      `${TOPIC}/01-tester.md`,
      report.replace('refund-bug', 'other-topic'),
    ]) {
      expect(await at.send({ message: `Folder: .\nHandover file: ${line}` })).toEqual({
        answer: { deny: `Master agent: name-${at.a1} is still at work. Send this once it has reported.` },
        passed: [],
      })
    }
    for (const line of [
      report,
      own.toUpperCase(),
      own.replace(/\//g, '\\'),
      `${own} (add the Proof part)`,
      `\`${report}\` still lacks Proof.`,
      `add Proof to ${report}.`,
      'still lacks Proof',
      '',
    ]) {
      const message = `Go on.\nHandover file: ${line}`
      expect((await at.send({ message })).passed).toMatchObject([{ message }])
    }
    expect((await at.member(at.a1)).report).toBe(own)
  })
}

test('a message to an agent that waits needs a new brief', async (_, on) => {
  const { at, report } = await waitingAgent(on)

  for (const [message, says] of [
    ['Go on.', FORM],
    [undefined, FORM],
    [brief(`${TOPIC}/02-tester.md`), FORM],
    [brief(report), 'next number'],
  ] as const) {
    const { answer, passed } = await at.send({ message })
    expect(answer.deny).toContain(says)
    expect(passed).toEqual([])
  }
  expect((await at.member(at.a1)).state).toBe('idle')
})

for (const by of ['id', 'name'] as const) {
  test(`with a brief, an agent that waits works again, called by its ${by}`, async (_, on) => {
    const { at, report } = await atWork(on)
    const to = by === 'id' ? at.a1 : `name-${at.a1}`
    for (let i = 0; i < 3; i++) await at.stop()
    await at.report()
    await at.clock.advance(1000)
    const second = `${TOPIC}/02-explorer.md`
    let during: Member | undefined
    const { passed } = await at.send({ to, message: brief(second, 'api') }, async () => {
      during = await at.member(at.a1)
      return { result: { success: true } }
    })

    expect(passed).toMatchObject([{ to, message: brief(at.path(second), `${at.cwd}/api`) }])
    expect(during).toMatchObject({
      state: 'working',
      report: at.path(second),
      folder: `${at.cwd}/api`,
      isMissing: false,
      reminders: 0,
      startedAt: at.clock.now(),
      endedAt: null,
    })
    expect(during?.messages.map(one => one.direction)).toEqual(['sent', 'received', 'sent'])
    expect(await at.member(at.a1)).toEqual(during!)
    expect(await at.stop()).toEqual({ block: REMINDER(at.path(second)) })
    expect((await at.spawn({ prompt: brief(report) }, at.a2)).answer.deny).toContain('next number')
  })
}

for (const [name, result] of [
  ['refused beneath', () => ({ deny: 'no' })],
  ['answered with an error', () => ({ isError: true, result: 'No such agent' })],
  ['not delivered', () => ({ result: { success: false, message: 'No such agent' } })],
  [
    'failing',
    () => {
      throw new Error('gone')
    },
  ],
] as const) {
  test(`more work that is ${name} leaves the agent as it was, and its file free`, async (_, on) => {
    const { at } = await waitingAgent(on)
    const before = await at.members()
    const message = brief(`${TOPIC}/02-explorer.md`)
    await at.send({ message }, result).catch(() => undefined)

    expect(await at.members()).toEqual(before)
    expect((await at.send({ message })).passed.length).toBe(1)
  })
}

test('of two briefs sent to it at once, an agent that waits gets one, and the other is refused', async (_, on) => {
  const { at } = await waitingAgent(on)
  const [first, second] = [2, 3].map(n => brief(`${TOPIC}/0${n}-explorer.md`))
  const sent = await Promise.all([at.send({ message: first }), at.send({ message: second })])

  expect(sent[0]?.passed.length).toBe(1)
  expect(sent[1]).toEqual({
    answer: { deny: `Master agent: name-${at.a1} is still at work. Send this once it has reported.` },
    passed: [],
  })
  expect((await at.member(at.a1)).report).toBe(at.path(`${TOPIC}/02-explorer.md`))
  expect((await at.spawn({ prompt: second }, at.a2)).passed.length).toBe(1)
})

for (const [label, answer] of [['', { deny: NOT_CHOSEN }], ['Per task', { deny: GONE }], ['Keep them', { result: { success: true } }]] as const) {
  test(`more work before the choice brings the box too: "${label}"`, async (_, on) => {
    const { at } = await waitingAgent(on)
    await at.mode('ask')
    at.pick = label
    const sent = at.send({ message: brief(`${TOPIC}/02-explorer.md`) })
    await at.clock.advance(1)

    expect((await sent).answer).toEqual(answer)
    expect(at.boxes).toBe(1)
  })
}

test('an agent let go while its brief is judged gets no work', async (_, on) => {
  const { at } = await waitingAgent(on)
  at.during = async call => {
    if (call !== 'exists') return
    at.during = async () => undefined
    await at.letGo()
  }
  const { answer, passed } = await at.send({ message: brief(`${TOPIC}/02-explorer.md`) })

  expect(answer.deny).toMatch(/^Master agent: this agent is gone/)
  expect(passed).toEqual([])
  expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isGone: true })
})

test('an agent that a /clear let go stays so when its message fails', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.send({ message: brief(`${TOPIC}/02-explorer.md`) }, async () => {
    await at.clear()
    return { deny: 'no' }
  })

  expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isGone: true })
})

test('an agent that is gone gets no more work, by a message or in another way', async (_, on) => {
  const { at, report } = await atWork(on, 'task')
  at.write(report)
  await at.report()
  const resume = { resume: { agentId: at.a1 }, prompt: 'Go on.', background: true }

  // Turning the mode off doesn't bring it back.
  for (const mode of ['task', null] as const) {
    await at.mode(mode)
    expect(await at.send({ message: brief(`${TOPIC}/02-explorer.md`) })).toEqual({ answer: { deny: GONE }, passed: [] })
    expect(await at.send({ to: `name-${at.a1}` })).toEqual({ answer: { deny: GONE }, passed: [] })
    expect(await at.spawn(resume)).toEqual({ answer: { deny: GONE }, passed: [] })
  }
})

test('while the mode is off, an agent that was not let go and one nobody noted get messages as they are', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.mode(null)

  expect((await at.send({})).passed).toMatchObject([{ message: 'Go on.' }])
  for (const id of [at.a1, at.a2]) {
    expect((await at.spawn({ resume: { agentId: id }, prompt: 'Go on.' })).passed).toMatchObject([{ prompt: 'Go on.' }])
  }
})

test('a session without members does not read the list for a message', async (_, on) => {
  const at = await host(on)
  at.reads = 0

  expect((await at.send({})).passed.length).toBe(1)
  expect((await at.spawn({ subagentType: 'Explore', resume: { agentId: at.a1 } })).passed.length).toBe(1)
  expect(at.reads).toBe(0)
})

test('an agent whose memory is 70% full gets no more work', async (_, on) => {
  for (const [tokens, passes] of [[699, 1], [700, 0]] as const) {
    const { at, report } = await atWork(on)
    at.write(report)
    at.use(at.a1, tokens)
    await at.report()
    const { answer, passed } = await at.send({ message: brief(`${TOPIC}/02-explorer.md`) })

    expect(passed.length).toBe(passes)
    if (passes === 0) expect(answer.deny).toMatch(/^Master agent: .*70% full/)
  }
})

test('an agent that wakes without a new brief is at work again, and keeps its file', async (_, on) => {
  const { at, report } = await waitingAgent(on)
  const { answer, passed } = await at.spawn({ resume: { agentId: at.a1 }, prompt: 'One more thing.', background: true })

  expect(answer.agentId).toBe(at.a1)
  expect(passed).toMatchObject([{ prompt: 'One more thing.' }])
  expect(await at.member(at.a1)).toMatchObject({ state: 'working', endedAt: null, report: at.path(report) })
})

test('messages of others, and to others, are left alone', async (_, on) => {
  const { at } = await waitingAgent(on)
  const before = await at.members()

  expect((await at.send({ agentId: 'b1' })).passed).toMatchObject([{ message: 'Go on.' }])
  expect((await at.send({ to: 'someone' })).passed).toMatchObject([{ message: 'Go on.' }])
  expect(await at.members()).toEqual(before)
})

// ---------- changes while agents work ----------

test('from keep to per task: those that wait are gone, one at work is once it ends', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.mode('task')
  await at.letGo()

  expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isGone: true })
  expect(await at.member(at.a2)).toMatchObject({ state: 'working', isGone: false })
  at.write(`${TOPIC}/02-explorer.md`)
  await at.report({ agentId: at.a2 })
  expect((await at.member(at.a2)).isGone).toBe(true)
})

test('from per task to keep: one at work stays after its end, a gone one stays gone', async (_, on) => {
  const { at, report } = await atWork(on, 'task')
  at.write(report)
  await at.report()
  await at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.mode('keep')
  at.write(`${TOPIC}/02-explorer.md`)
  await at.report({ agentId: at.a2 })

  expect((await at.member(at.a1)).isGone).toBe(true)
  expect((await at.member(at.a2)).isGone).toBe(false)
})

test('an agent that ends while the user is asked again waits for the choice', async (_, on) => {
  const { at, report } = await atWork(on)
  await at.mode('ask')
  at.write(report)
  await at.report()

  expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isGone: false })
})

test('turned off while an agent works, it is still held, and gone once it ends', async (_, on) => {
  const { at, report } = await atWork(on)
  await at.mode(null)

  expect(await at.stop()).toEqual({ block: REMINDER(at.path(report)) })
  at.write(report)
  await at.report()
  expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isGone: true })
})

test('after a /clear only agents at work are left, and are gone once they end', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.raise('classic.SessionStart', { source: 'compact' }, () => ({}))
  expect((await at.members()).length).toBe(2)
  await at.clear()

  expect((await at.members()).map(one => one.id)).toEqual([at.a2])
  expect(await at.stop(at.a2)).toEqual({ block: REMINDER(at.path(`${TOPIC}/02-explorer.md`)) })
  expect((await at.spawn({ resume: { agentId: at.a1 } })).answer).toEqual({ deny: GONE })
  at.write(`${TOPIC}/02-explorer.md`)
  await at.report({ agentId: at.a2 })
  expect(await at.member(at.a2)).toMatchObject({ state: 'idle', isGone: true })
})

test('a resume into another conversation does as a /clear, and one of the same keeps the agents', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.raise('classic.SessionStart', { source: 'resume' }, () => ({}))
  expect(await at.members()).toMatchObject([{ id: at.a1, isGone: false }, { id: at.a2, isGone: false }])

  await at.swap('resume')
  expect(await at.members()).toMatchObject([{ id: at.a2, state: 'working', isGone: true }])
})

for (const source of ['clear', 'resume'] as const) {
  for (const isEmptied of [true, false]) {
    test(`an agent at work during a ${source} keeps its handover file, with the state ${isEmptied ? 'emptied' : 'kept'}`, async (_, on) => {
      const { at, report } = await atWork(on)
      at.isEmptied = isEmptied
      const follows = async () => {
        // By this the guard knows its file, and the diagram that it is going.
        expect(await at.memberOf(at.a1)).toMatchObject({ type: 'explorer', member: { report: at.path(report), state: 'working' } })
      }
      await at.swap(source, follows)
      await follows()
      expect(await at.member(at.a1)).toMatchObject({ isGone: true })
      expect(await at.stop()).toEqual({ block: REMINDER(at.path(report)) })
      expect((await at.member(at.a1)).reminders).toBe(1)

      // A second one, while it is still at work.
      await at.swap(source, follows)
      await follows()
      expect(await at.stop()).toEqual({ block: REMINDER(at.path(report)) })
      expect(await at.stop()).toEqual({})
      expect((await at.report()).text).toContain(at.path(report))
      expect(await at.member(at.a1)).toMatchObject({ state: 'idle', isGone: true, isMissing: true })
      await at.swap(source)
      expect(await at.members()).toEqual([])
    })
  }
}

test('an agent that ends as the conversation is cleared tells of its missing file, and is left out', async (_, on) => {
  const { at, report } = await atWork(on)
  await at.swap('clear', async () => {
    expect((await at.report()).text).toContain(at.path(report))
  })

  expect(await at.members()).toEqual([])
  expect((await at.spawn({ resume: { agentId: at.a1 } })).answer).toEqual({ deny: GONE })
})

test('an agent whose start is under way at a /clear finishes, and is going', async (_, on) => {
  const { at } = await atWork(on)
  const second = `${TOPIC}/02-explorer.md`
  await at.spawn({ prompt: brief(second) }, at.a2, () => at.clear())
  expect(await at.members()).toMatchObject([
    { id: at.a1, state: 'working', isGone: true },
    { id: at.a2, state: 'working', isGone: true, report: at.path(second) },
  ])
})

test('an agent that starts between the end of a conversation and the next is kept beside the others', async (_, on) => {
  const { at } = await atWork(on)
  const second = `${TOPIC}/02-explorer.md`
  await at.swap('clear', () => at.spawn({ prompt: brief(second) }, at.a2))
  expect((await at.members()).map(one => one.id)).toEqual([at.a1, at.a2])
  expect(await at.stop(at.a2)).toEqual({ block: REMINDER(at.path(second)) })
})

test('the mode turned off as the conversation is cleared: an agent at work still finishes', async (_, on) => {
  const { at, report } = await waitingAgent(on)
  const second = `${TOPIC}/02-explorer.md`
  await at.spawn({ prompt: brief(second) }, at.a2)
  await at.swap('clear', async () => {
    await at.mode(null)
    await at.letGo()
  })
  expect(await at.members()).toMatchObject([{ id: at.a2, state: 'working', isGone: true }])
  expect(await at.stop(at.a2)).toEqual({ block: REMINDER(at.path(second)) })
  at.write(second)
  expect((await at.report({ agentId: at.a2 })).text).toBe('Done.')
  expect(report).not.toBe(second)
})

test('a handover file of before a /clear is given to nobody else', async (_, on) => {
  const { at, report } = await atWork(on)
  await at.clear()

  expect((await at.spawn({ prompt: brief(report) }, at.a2)).answer.deny).toMatch(/next number/)
})

test('an agent at work is still known when the state cannot be written at the /clear', async (_, on) => {
  const { at, report } = await atWork(on)
  await at.swap('clear', async () => {
    at.fails = call => call === 'state'
  })
  at.fails = () => false

  expect(await at.memberOf(at.a1)).toMatchObject({ member: { report: at.path(report) } })
  expect(await at.stop()).toEqual({ block: REMINDER(at.path(report)) })
})

test('an agent that another copy of the module noted is kept through a /clear', async (_, on) => {
  const { at } = await atWork(on)
  const second = at.path(`${TOPIC}/02-explorer.md`)
  // As the copy from before a reload does, with an agent whose start was under way.
  const { state } = at.engine()
  const kept = { plugin: 'master-session', key: 'crew' } as const
  const { value } = (await state.get(kept)) as { value: { shape: string; value: Member[] } }
  await state.set(kept, { ...value, value: [...value.value, { ...value.value[0], id: at.a2, report: second }] } as never)
  await at.clear()

  expect(await at.members()).toMatchObject([{ id: at.a1, isGone: true }, { id: at.a2, isGone: true, report: second }])
  expect(await at.stop(at.a2)).toEqual({ block: REMINDER(second) })
})

test('agents that wait are left out when the state cannot be written at the /clear', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.spawn({ prompt: brief(`${TOPIC}/02-explorer.md`) }, at.a2)
  await at.swap('clear', async () => {
    at.fails = call => call === 'state'
  })
  expect(await at.members()).toMatchObject([{ id: at.a2, state: 'working', isGone: true }])
  at.fails = () => false

  expect((await at.spawn({ resume: { agentId: at.a1 } })).answer).toEqual({ deny: GONE })
  at.write(`${TOPIC}/02-explorer.md`)
  await at.report({ agentId: at.a2 })
  expect(await at.members()).toMatchObject([{ id: at.a2, state: 'idle', isGone: true }])
})

test('a late event does not bring back an agent that a /clear left out', async (_, on) => {
  const { at } = await waitingAgent(on)
  await at.clear()

  expect(await at.memberOf(at.a1)).toEqual({ type: 'explorer' })
  expect(await at.stop()).toEqual({})
  expect((await at.report()).text).toBe('Done.')
  expect(await at.members()).toEqual([])
})

test('eight offers at once are answered alike, however slow the list is', async (_, on) => {
  const at = await host(on, 'keep')
  for (const isOffered of [true, false]) {
    at.during = async () => undefined
    await at.mode(isOffered ? 'keep' : null)
    at.during = async () => at.clock.sleep(1500)
    const all = Promise.all(TYPES.map(type => at.offer(`master-session:${type}`)))
    await at.clock.settle()
    await at.clock.advance(1500)

    expect(await all).toEqual(TYPES.map(() => ({ isOffered })))
  }
})

test('when the list cannot be read, the types are offered as they were last', async (_, on) => {
  const at = await host(on, 'keep')
  const isUnread = (call: string) => call === 'read' || call === 'exists'
  for (const isOn of [true, false]) {
    at.fails = () => false
    await at.mode(isOn ? 'keep' : null)
    await at.offer('master-session:tester')
    at.fails = isUnread
    expect(await at.offer('master-session:tester')).toEqual({ isOffered: isOn })
  }
})

test('the eight types are offered only while the mode is on, and others always', async (_, on) => {
  const at = await host(on, null)
  for (const isOn of [false, true]) {
    await at.mode(isOn ? 'ask' : null)
    for (const type of TYPES) expect(await at.offer(`master-session:${type}`)).toEqual({ isOffered: isOn })
    for (const other of ['Explore', 'tester', 'other:tester']) expect(await at.offer(other)).toEqual({ isOffered: true })
  }
})

test('while the list of sessions cannot be read and was not before, the mode counts as off', async (_, on) => {
  const at = await host(on)
  // Saving the mode made it known; with another session's in its place this one is as after a new start.
  await host(on)
  at.fails = call => call === 'read' || call === 'exists'

  expect((await at.spawn({ subagentType: 'Explore' })).passed.length).toBe(1)
  expect(await at.offer('master-session:tester')).toEqual({ isOffered: false })
})
