import type { EngineInterface } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import {
  askMode,
  crewMode,
  formatCrew,
  parseCrew,
  readChoice,
  renewCrewMode,
  setCrewMode,
  type CrewMode,
} from '../hooks/crew-mode'
import { HOUR, fakeDisk, record, slashes, type On } from './world'

const DAY = 24 * HOUR
const QUESTION = 'How should agents work in this session?'
const OTHER = 'zebra-session'

let hosts = 0

/**
 * What the module is handed as `$`: nothing in the plugin calls it yet. The
 * app's records are remembered between tests, so each test gets its own days,
 * folders and conversations.
 */
function host(on: On) {
  hosts += 1
  const clock = mock.clock(on, { now: Date.parse('2026-12-05T12:00:00Z') + hosts * 100 * DAY })
  const disk = fakeDisk(clock)
  const config = `C:/cfg${hosts}`
  const app = `C:/app${hosts}`
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: config, LOCALAPPDATA: app }
  const list = `${config}/master-agents.txt`
  const own = `own-conversation-${hosts}`
  const at = {
    clock,
    own,
    /** The day it was so many days ago. */
    day: (ago = 0) => new Date(clock.now() - ago * DAY).toISOString().slice(0, 10),
    line: (id: string, mode: CrewMode, ago = 0) => `${id}\t${at.day(ago)}\t${mode}\n`,
    /** Puts the list on disk, in the order given. */
    put: (...lines: string[]) => disk.put(list, lines.join('')),
    text: () => disk.files.get(list)?.text,
    /** The app's record of this session: its conversations, oldest first. */
    conversations: (...ids: string[]) =>
      disk.put(`${app}/Claude-Data/claude-code-sessions/org/account/local_app${hosts}.json`, record(ids, 'platform')),
    /** Every path written to. */
    writes: [] as string[],
    /** What reading, or writing, the list fails with. */
    readError: '',
    writeError: '',
    /** Every call of a tool. */
    asked: [] as unknown[],
    /** What the box does, given what the user picks or types. */
    answer: (async () => ({ deny: 'no answer set' })) as () => Promise<unknown>,
    pick: (text: string) => void (at.answer = async () => ({ result: { questions: [], answers: { [QUESTION]: text } } })),
  }
  const $ = {
    clock: { now: async () => clock.now() },
    env: { get: async (name: string) => env[name] },
    session: { id: async () => own },
    fs: {
      list: async (path: string) => disk.list(path),
      read: async (path: string) => {
        if (at.readError && slashes(path) === list) throw new Error(at.readError)
        return disk.read(path)
      },
      write: async (path: string, text: string) => {
        if (at.writeError) throw new Error(at.writeError)
        at.writes.push(slashes(path))
        disk.put(slashes(path), text)
      },
    },
    tool: {
      call: async (input: unknown) => {
        at.asked.push(input)
        return at.answer()
      },
    },
  } as unknown as EngineInterface

  return { $, at, list }
}

// ---------- the text ----------

test('a good line is read, whatever its mode, and written back as it was', () => {
  const text = 'another-session\t2026-12-01\task\nconversation-1\t2026-12-05\tkeep\nzebra-session\t2026-11-05\ttask\n'
  const entries = parseCrew(text, '2026-12-05')

  expect([...entries]).toEqual([
    ['another-session', { day: '2026-12-01', mode: 'ask' }],
    ['conversation-1', { day: '2026-12-05', mode: 'keep' }],
    ['zebra-session', { day: '2026-11-05', mode: 'task' }],
  ])
  expect(formatCrew(entries)).toBe(text)
})

test('the lines are written sorted by id', () => {
  const entries = parseCrew('zebra-session\t2026-12-05\ttask\nanother-session\t2026-12-05\tkeep\n', '2026-12-05')

  expect(formatCrew(entries)).toBe('another-session\t2026-12-05\tkeep\nzebra-session\t2026-12-05\ttask\n')
})

for (const [name, line] of [
  ['a mode there is not', 'conversation-1\t2026-12-05\tforever'],
  ['a line of two fields', 'conversation-1\t2026-12-05'],
  ['a line 31 days old', 'conversation-1\t2026-11-04\tkeep'],
  ['a day that is none', 'conversation-1\ttoday\tkeep'],
  ['an id that is none', 'x y\t2026-12-05\tkeep'],
] as const) {
  test(`${name} is dropped`, () => {
    expect(parseCrew(`${line}\n`, '2026-12-05').size).toBe(0)
  })
}

test('only the two labels are a choice', () => {
  expect(readChoice('Keep them')).toBe('keep')
  expect(readChoice(' Per task\n')).toBe('task')
  for (const other of ['', 'maybe later', 'keep them', 'Keep them, but the tester per task']) {
    expect(readChoice(other)).toBe(null)
  }
})

// ---------- whether the mode is on ----------

test('without a list the mode is off', async (_, on) => {
  const { $ } = host(on)

  expect(await crewMode($)).toBe(null)
})

for (const mode of ['ask', 'keep', 'task'] as const) {
  test(`a session on the list has its mode: ${mode}`, async (_, on) => {
    const { $, at } = host(on)
    at.put(at.line(at.own, mode))

    expect(await crewMode($)).toBe(mode)
  })
}

test('the mode stays through a /clear, and the newest conversation says which', async (_, on) => {
  const { $, at } = host(on)
  at.conversations('first-conversation', 'second-conversation', at.own)
  at.put(at.line('first-conversation', 'keep'), at.line('second-conversation', 'task'))

  expect(await crewMode($)).toBe('task')
})

test("another session's mode is not this one's", async (_, on) => {
  const { $, at } = host(on)
  at.conversations(at.own)
  at.put(at.line(OTHER, 'keep'))

  expect(await crewMode($)).toBe(null)
})

test('a list that is there but cannot be read is an error, and is not written over', async (_, on) => {
  const { $, at } = host(on)
  at.put(at.line(OTHER, 'keep'))
  at.readError = 'master-session: $.fs.read(C:\\cfg\\master-agents.txt) failed: EBUSY'

  await expect(crewMode($)).rejects.toThrow('EBUSY')
  await expect(setCrewMode($, 'keep')).rejects.toThrow('EBUSY')
  await expect(renewCrewMode($)).rejects.toThrow('EBUSY')
  expect(at.writes).toEqual([])
})

test('a missing list is told by the end of the error the engine gives', async (_, on) => {
  const { $, at } = host(on)
  at.readError = 'master-session: $.fs.read(C:\\cfg\\master-agents.txt) failed: ENOENT'

  expect(await crewMode($)).toBe(null)
})

// ---------- turning it on and off ----------

test('turning it on writes this session to its own list, beside the others', async (_, on) => {
  const { $, at, list } = host(on)
  await setCrewMode($, 'ask')
  expect(at.text()).toBe(at.line(at.own, 'ask'))

  at.put(at.line(OTHER, 'task', 3), at.line(at.own, 'ask', 1))
  await setCrewMode($, 'keep')
  expect(at.text()).toBe(at.line(at.own, 'keep') + at.line(OTHER, 'task', 3))
  // So nothing went to master-sessions.txt.
  expect(at.writes).toEqual([list, list])
})

test('turning it off takes off every conversation of this session, and no other', async (_, on) => {
  const { $, at, list } = host(on)
  at.conversations('early-conversation', at.own)
  at.put(at.line('early-conversation', 'keep', 2), at.line(at.own, 'keep'), at.line(OTHER, 'task', 3))
  await setCrewMode($, null)

  expect(at.text()).toBe(at.line(OTHER, 'task', 3))
  expect(at.writes).toEqual([list])
})

test('turning it off writes nothing when this session is not on the list', async (_, on) => {
  const { $, at } = host(on)
  await setCrewMode($, null)
  at.put(at.line(OTHER, 'task'))
  await setCrewMode($, null)

  expect(at.writes).toEqual([])
})

// ---------- renewing ----------

test('a session in use is renewed once a day, with its mode', async (_, on) => {
  const { $, at } = host(on)
  at.put(at.line(at.own, 'task', 20), at.line(OTHER, 'keep', 20))
  await renewCrewMode($)
  await renewCrewMode($)

  expect(at.text()).toBe(at.line(at.own, 'task') + at.line(OTHER, 'keep', 20))
  expect(at.writes.length).toBe(1)
})

test('after a /clear the new conversation is added, with the mode it had', async (_, on) => {
  const { $, at } = host(on)
  at.conversations('early-conversation', at.own)
  at.put(at.line('early-conversation', 'keep'))
  await renewCrewMode($)

  expect(at.text()).toBe(at.line('early-conversation', 'keep') + at.line(at.own, 'keep'))
})

test('a session that is not on the list is not added by renewing', async (_, on) => {
  const { $, at } = host(on)
  await renewCrewMode($)
  at.put(at.line(OTHER, 'keep', 2))
  await renewCrewMode($)

  expect(at.writes).toEqual([])
})

// ---------- the box ----------

const KEEP = 'Each agent stays and remembers its work until the session ends'
const TASK = 'Each agent does one task, writes its file and is gone'
const box = (keep: string, task: string) => ({
  tool: 'AskUserQuestion',
  questions: [
    {
      question: QUESTION,
      header: 'Agents',
      multiSelect: false,
      options: [
        { label: 'Keep them', description: keep },
        { label: 'Per task', description: task },
      ],
    },
  ],
})

for (const [label, mode] of [['Keep them', 'keep'], ['Per task', 'task']] as const) {
  test(`the box is asked once, and "${label}" is saved and answered`, async (_, on) => {
    const { $, at } = host(on)
    at.put(at.line(at.own, 'ask'))
    at.pick(label)

    expect(await askMode($)).toBe(mode)
    expect(at.asked).toEqual([box(KEEP, TASK)])
    expect(at.text()).toBe(at.line(at.own, mode))
  })
}

for (const [mode, asked] of [
  ['keep', box(`${KEEP} (on now)`, TASK)],
  ['task', box(KEEP, `${TASK} (on now)`)],
] as const) {
  test(`the box says that ${mode} is on now`, async (_, on) => {
    const { $, at } = host(on)
    at.put(at.line(at.own, mode))
    await askMode($)

    expect(at.asked).toEqual([asked])
  })
}

for (const [name, answer] of [
  ['refused', async () => ({ deny: 'not now' })],
  ['answered with an error', async () => ({ isError: true, result: 'The user dismissed the box', text: 'dismissed' })],
  ['answered with an error that has no result', async () => ({ isError: true, result: undefined })],
  ['answered with an error beside a label', async () => ({ isError: true, result: { answers: { [QUESTION]: 'Per task' } } })],
  ['left without an answer', async () => ({ result: { questions: [], answers: {} } })],
  ['answered without answers', async () => ({ result: { questions: [] } })],
  ['answered with something else than text', async () => ({ result: { answers: { [QUESTION]: ['Keep them'] } } })],
  ["answered in the user's own words", async () => ({ result: { answers: { [QUESTION]: 'maybe later' } } })],
  [
    'dismissed',
    async () => {
      throw new Error('dismissed')
    },
  ],
] as const) {
  test(`a box that is ${name} chooses nothing, and the mode stays`, async (_, on) => {
    const { $, at } = host(on)
    at.put(at.line(at.own, 'keep'))
    at.answer = answer

    expect(await askMode($)).toBe(null)
    expect(at.asked.length).toBe(1)
    expect(at.writes).toEqual([])
  })
}

test('a choice that cannot be saved is an error', async (_, on) => {
  const { $, at } = host(on)
  at.put(at.line(at.own, 'ask'))
  at.pick('Keep them')
  at.writeError = 'read-only'

  await expect(askMode($)).rejects.toThrow('read-only')
})
