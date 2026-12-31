import type { EngineInterface, UiPane } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { liveFileName } from '../hooks/publish'
import { PANE, readGroup, watchGroup, type Group } from '../hooks/watch'
import type { LiveMessage, LiveStatus } from '../types'
import { APP, BRIEF, GROUP, HOUR, PEER, ends, fakeDisk, prompt, record, says, starts, status, type On } from './world'

const MASTER = GROUP
const OWN = 'own-conversation'
const DAY = 24 * HOUR

let hosts = 0

/**
 * What the watcher is handed as `$`: nothing in the plugin starts it yet. The
 * modules under it keep what they read, so each test gets its own days and folders.
 */
function host(on: On) {
  hosts += 1
  const clock = mock.clock(on, { now: Date.parse('2026-12-05T12:00:00Z') + hosts * 10 * DAY })
  const disk = fakeDisk(clock)
  const config = `C:/cfg${hosts}`
  const live = `${config}/master-session-live`
  const app = `C:/app${hosts}`
  const records = `${app}/Claude-Data/claude-code-sessions/org/account`
  const transcripts = `${config}/projects/shop`
  const store: Record<string, unknown> = {}
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: config, LOCALAPPDATA: app }
  const pane = (isShown: boolean): UiPane => ({ id: PANE, title: '', isShown, isFocused: false, isPlaced: true })
  const at = {
    clock,
    disk,
    live,
    records,
    transcripts,
    store,
    sessionId: OWN,
    panes: [pane(true)],
    show: (isShown: boolean) => void (at.panes = [pane(isShown)]),
    /** Every file call: `list <path>` and so on. */
    calls: [] as string[],
    /** Calls that fail while this says so. */
    fails: (_call: string) => false,
    listTakesMs: 0,
    running: 0,
    mostRunning: 0,
    timers: 0,
    /** Writes a session's status file, now. */
    publish: (over: Partial<LiveStatus>, mtimeMs?: number) => {
      const one = status({ at: clock.now(), ...over })
      disk.put(`${live}/${liveFileName(one)}`, JSON.stringify(one), mtimeMs)
      return one
    },
    /** The app's record of a session, as it is written when it is named or archived. */
    list: (appId: string, conversations: string[], title: string, isArchived = false) =>
      disk.put(
        `${records}/${appId}.json`,
        JSON.stringify({ ...(JSON.parse(record(conversations, title)) as object), isArchived }),
      ),
    transcript: (id: string, text: string, mtimeMs?: number) => disk.put(`${transcripts}/${id}.jsonl`, text, mtimeMs),
    reads: (folder = live) => at.calls.filter(one => one.startsWith(`read ${folder}`)).length,
  }
  const asked = async <T>(name: string, answer: () => T): Promise<T> => {
    at.calls.push(name)
    if (at.fails(name)) throw new Error('EBUSY')
    return answer()
  }
  const $ = {
    clock: {
      now: async () => clock.now(),
      every: (ms: number, fn: () => void) => {
        let isOn = true
        at.timers += 1
        const next = async () => {
          await clock.sleep(ms)
          if (!isOn) return
          fn()
          void next()
        }
        void next()
        return {
          cancel: () => {
            if (isOn) at.timers -= 1
            isOn = false
          },
        }
      },
    },
    env: { get: async (name: string) => env[name] },
    store: { get: async (key: string) => store[key] },
    session: { id: async () => at.sessionId },
    ui: {
      panes: async () => {
        if (at.fails('panes')) throw new Error('gone')
        return at.panes
      },
    },
    fs: {
      list: async (path: string) => {
        at.running += 1
        at.mostRunning = Math.max(at.mostRunning, at.running)
        try {
          if (at.listTakesMs > 0) await clock.sleep(at.listTakesMs)
          return await asked(`list ${path}`, () => disk.list(path))
        } finally {
          at.running -= 1
        }
      },
      stat: (path: string) => asked(`stat ${path}`, () => disk.stat(path)),
      read: (path: string, part?: { offset?: number; length?: number }) =>
        asked(`read ${path}`, () => disk.read(path, part)),
    },
  } as unknown as EngineInterface

  return { $, at }
}

type Host = ReturnType<typeof host>['at']

/** A master (this session) with one sub-session, both publishing. */
function masterWithSub(at: Host) {
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform' })
  at.publish({ id: 'web', title: 'web-app' })
}

/** Watches until the first group is there, and forgets what that took. */
async function watch($: EngineInterface, at: Host) {
  const groups: Group[] = []
  const watcher = watchGroup($, group => void groups.push(group))
  await at.clock.settle()
  const first = groups[0]
  groups.length = 0
  at.calls.length = 0

  return { groups, first, stop: watcher.stop }
}

const titles = (group: Group | undefined) => group?.others.map(one => one.title).sort()
const sent = (at: number, peer: string, id = `sent-${at}`): LiveMessage => ({ id, direction: 'sent', peer, at })
const working = says('TodoWrite', { todos: [{ content: 'Add export', status: 'in_progress' }] })
const everyGroup = async ($: EngineInterface, at: Host) => readGroup($, at.clock.now(), { useFiles: true })

// ---------- when it reads, and when it says so ----------

test('unchanged files are listed once a check, and neither read nor announced', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, first, stop } = await watch($, at)
  expect(first?.center?.title).toBe('platform')
  expect(titles(first)).toEqual(['web-app'])

  await at.clock.advance(5_000)
  expect(at.calls).toEqual(Array.from({ length: 10 }, () => `list ${at.live}`))
  expect(groups).toEqual([])
  stop()
})

test('a changed file is read alone, and announced once', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  await at.clock.advance(1_000)
  at.publish({ id: 'web', title: 'web-app', state: 'working' })
  await at.clock.advance(2_000)

  expect(at.calls.filter(one => one.startsWith('read'))).toEqual([`read ${at.live}/${PEER}.json`])
  expect(groups.map(group => group.others[0]?.state)).toEqual(['working'])
  stop()
})

test('a sign of life, the same but for its time, is no change, in whatever order they come', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const search = { id: 'search', appId: APP, title: 'search', state: 'working' } as const
  const web = { id: 'web', title: 'web-app', state: 'working' } as const
  at.publish(search)
  const { groups, stop } = await watch($, at)
  for (const one of [web, search, web]) {
    at.publish(one)
    await at.clock.advance(1_000)
  }

  expect(groups.map(group => titles(group))).toEqual([['search', 'web-app']])
  stop()
})

for (const [name, hide, show] of [
  ['behind another tab or off screen', (at: Host) => at.show(false), (at: Host) => at.show(true)],
  ['closed', (at: Host) => void (at.panes = []), (at: Host) => at.show(true)],
  ['turned off', (at: Host) => void (at.store.pane = false), (at: Host) => void (at.store.pane = true)],
] as const) {
  test(`with the pane ${name} no file is touched, and once it is back they are read at once`, async (_, on) => {
    const { $, at } = host(on)
    masterWithSub(at)
    const { groups, stop } = await watch($, at)
    hide(at)
    // The setting is another session's to change: it is known within 5 s.
    await at.clock.advance(6_000)
    at.calls.length = 0
    at.publish({ id: 'web', title: 'web-app', state: 'working' })
    await at.clock.advance(10 * 60_000)
    expect(at.calls).toEqual([])
    expect(groups).toEqual([])

    at.publish({ id: 'web', title: 'web-app', state: 'working' })
    show(at)
    await at.clock.advance(name === 'turned off' ? 5_500 : 500)
    expect(groups[0]?.others[0]?.state).toBe('working')
    stop()
  })
}

test('a half-written file keeps the last good status and is read again at the next check', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  const whole = JSON.stringify(status({ id: 'web', title: 'web-app', state: 'working', at: at.clock.now() }))
  at.disk.put(`${at.live}/${PEER}.json`, whole.slice(0, 80), at.clock.now() + 1)
  await at.clock.advance(500)
  expect(at.reads()).toBe(1)
  expect(groups).toEqual([])

  // The rest lands within the same tick of the file's clock.
  at.disk.put(`${at.live}/${PEER}.json`, whole, at.clock.now() - 499)
  await at.clock.advance(500)
  expect(at.reads()).toBe(2)
  expect(groups.map(group => group.others[0]?.state)).toEqual(['working'])
  stop()
})

test('a foreign file is not shown, not deleted and not read for ever', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.disk.put(`${at.live}/notes.json`, '{"mine":true}')
  at.disk.put(`${at.live}/copy of web.json`, JSON.stringify(status({ id: 'copy', appId: '', title: 'copy', at: at.clock.now() })))
  at.disk.put(`${at.live}/readme.txt`, 'hello')
  const { first, stop } = await watch($, at)
  expect(titles(first)).toEqual(['web-app'])

  await at.clock.advance(60_000)
  at.calls.length = 0
  await at.clock.advance(10_000)
  expect(at.reads()).toBe(0)
  expect(at.disk.files.has(`${at.live}/notes.json`)).toBe(true)
  stop()
})

test('a session killed at work turns idle, with no change of its file', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.publish({ id: 'web', title: 'web-app', state: 'working' })
  const { groups, first, stop } = await watch($, at)
  expect(first?.others[0]?.state).toBe('working')
  await at.clock.advance(170_000)
  expect(groups).toEqual([])
  await at.clock.advance(60_000)

  expect(groups.map(group => group.others[0]?.state)).toEqual(['idle'])
  expect(at.reads()).toBe(0)
  stop()
})

test('a file or a call that fails loses neither the rest of the group nor the watcher', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.publish({ id: 'search', appId: APP, title: 'search' })
  at.fails = call => call === `read ${at.live}/${APP}.json`
  const { groups, first, stop } = await watch($, at)
  expect(titles(first)).toEqual(['web-app'])

  at.fails = () => true
  at.publish({ id: 'web', title: 'web-app', state: 'working' })
  await at.clock.advance(2_000)
  expect(groups).toEqual([])

  at.fails = () => false
  await at.clock.advance(500)
  expect(groups).toHaveLength(1)
  expect(titles(groups[0])).toEqual(['search', 'web-app'])
  stop()
})

test('checks never overlap: a slow one delays the next', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  at.listTakesMs = 1_800
  at.mostRunning = 0
  at.publish({ id: 'web', title: 'web-app', state: 'working' })
  await at.clock.advance(10_000)

  expect(at.mostRunning).toBe(1)
  expect(at.calls.filter(one => one.startsWith('list')).length).toBeLessThanOrEqual(5)
  expect(groups).toHaveLength(1)
  stop()
})

test('after stop no timer is left and nothing is announced, not even by a check under way', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  at.publish({ id: 'web', title: 'web-app', state: 'working' })
  at.listTakesMs = 1_000
  await at.clock.advance(600)
  stop()
  await at.clock.advance(5_000)

  expect(at.timers).toBe(0)
  expect(groups).toEqual([])
  const { length } = at.calls
  await at.clock.advance(60_000)
  expect(at.calls).toHaveLength(length)
})

// ---------- dots ----------

test('a new sent message is one dot, from when it is first seen, for the length of its glide', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  const message = sent(at.clock.now() + 100, MASTER)
  at.publish({ id: 'web', title: 'web-app', messages: [message] })
  await at.clock.advance(500)
  const seenAt = at.clock.now()
  expect(groups.map(group => group.dots)).toEqual([[{ from: 'web', to: OWN, count: 1, at: seenAt }]])

  // Another change while it glides keeps it, and a later one finds it gone.
  at.publish({ id: 'web', title: 'web-app', messages: [message], state: 'working' })
  await at.clock.advance(500)
  at.publish({ id: 'web', title: 'web-app', messages: [message], state: 'waiting', why: 'question' })
  await at.clock.advance(1_500)
  expect(groups.map(group => group.dots.map(dot => dot.at)).slice(0, 2)).toEqual([[seenAt], [seenAt]])
  at.publish({ id: 'web', title: 'web-app', messages: [message], state: 'idle' })
  await at.clock.advance(500)
  expect(groups.at(-1)?.dots).toEqual([])
  stop()
})

test('several messages one way within a second are one dot with a count; the other way is its own', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  const now = at.clock.now()
  at.publish({ id: 'web', title: 'web-app', messages: [sent(now, MASTER, 'a'), sent(now + 300, MASTER, 'b')] })
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform', messages: [sent(now, PEER, 'a')] })
  await at.clock.advance(500)
  const dots = [
    { from: 'web', to: OWN, count: 2, at: now + 500 },
    { from: OWN, to: 'web', count: 1, at: now + 500 },
  ]
  expect(groups[0]?.dots).toHaveLength(2)
  expect(groups[0]?.dots).toEqual(expect.arrayContaining(dots))

  // One more while they glide joins its dot.
  const more = [sent(now, MASTER, 'a'), sent(now + 300, MASTER, 'b'), sent(now + 600, MASTER, 'c')]
  at.publish({ id: 'web', title: 'web-app', messages: more })
  await at.clock.advance(500)
  expect(groups[1]?.dots.find(dot => dot.from === 'web')).toEqual({ from: 'web', to: OWN, count: 3, at: now + 500 })
  stop()
})

test('a message sets off one dot, though its session learns its app id or clears just after', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.publish({ id: 'billing', appId: '', title: 'billing-api' })
  const { groups, stop } = await watch($, at)
  const messages = [sent(at.clock.now(), MASTER)]
  at.publish({ id: 'billing', appId: '', title: 'billing-api', messages })
  await at.clock.advance(2_000)
  expect(groups.flatMap(group => group.dots)).toHaveLength(1)

  // Its file moves to the new name.
  at.disk.remove(`${at.live}/billing.json`)
  at.publish({ id: 'billing', appId: APP, title: 'billing-api', messages })
  await at.clock.advance(2_000)
  at.publish({ id: 'billing-2', appId: APP, title: 'billing-api', messages })
  await at.clock.advance(2_000)
  expect(groups).toHaveLength(3)
  expect(groups.slice(1).flatMap(group => group.dots)).toEqual([])
  stop()
})

test('messages that are old, already seen or for nobody in the group give no dot and no change', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  const now = at.clock.now()
  const messages = [
    sent(now - 5_001, MASTER, 'old'),
    sent(now, '', 'by-name'),
    sent(now, 'local_00000000-0000-4000-8000-0000000000ff', 'outside'),
    sent(now, PEER, 'itself'),
  ]
  at.publish({ id: 'web', title: 'web-app', messages })
  await at.clock.advance(1_000)
  expect(groups).toEqual([])

  at.publish({ id: 'web', title: 'web-app', messages: [...messages, sent(now + 1_000, MASTER, 'new')] })
  await at.clock.advance(1_000)
  at.publish({ id: 'web', title: 'web-app', messages: [...messages, sent(now + 1_000, MASTER, 'new')] })
  await at.clock.advance(3_000)
  expect(groups).toHaveLength(1)
  stop()
})

test('a message to a session that is still starting sets off its dot once that one is there', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  const messages = [sent(at.clock.now(), APP)]
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform', messages })
  await at.clock.advance(12_000)
  expect(groups).toEqual([])

  at.publish({ id: 'billing', appId: APP, title: 'billing-api' })
  await at.clock.advance(500)
  expect(groups.at(-1)?.dots).toEqual([{ from: OWN, to: 'billing', count: 1, at: at.clock.now() }])
  at.publish({ id: 'billing', appId: APP, title: 'billing-api', state: 'working' })
  await at.clock.advance(20_000)
  at.publish({ id: 'billing', appId: APP, title: 'billing-api', state: 'idle' })
  await at.clock.advance(500)
  expect(groups.at(-1)?.dots).toEqual([])
  stop()
})

test('waking up fires no burst of old dots', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  at.show(false)
  await at.clock.advance(1_000)
  const now = at.clock.now()
  at.publish({ id: 'web', title: 'web-app', messages: [1, 2, 3].map(n => sent(now + n, MASTER, `m${n}`)), state: 'waiting', why: 'steps' })
  await at.clock.advance(HOUR)
  at.show(true)
  await at.clock.advance(500)

  expect(groups).toHaveLength(1)
  expect(groups[0]?.dots).toEqual([])
  expect(groups[0]?.others[0]?.state).toBe('waiting')
  stop()
})

// ---------- who is in it ----------

test('in a master the middle is itself; others of its group stand around, strangers do not', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.publish({ id: 'other', appId: APP, title: 'other', groups: ['local_other'] })
  const group = await everyGroup($, at)

  expect(group.me).toEqual({ role: 'master', groups: [GROUP] })
  expect(group.center?.id).toBe(OWN)
  expect(titles(group)).toEqual(['web-app'])
})

test('in a sub-session the middle is its most recently active unarchived master, and itself stands around it', async (_, on) => {
  const { $, at } = host(on)
  const now = at.clock.now()
  const LATER = 'local_00000000-0000-4000-8000-00000000000d'
  at.publish({ id: OWN, appId: APP, title: 'billing-api' })
  at.publish({ id: 'web', title: 'web-app' })
  at.publish({ id: 'first', appId: MASTER, role: 'master', title: 'first', at: now - HOUR })
  at.publish({ id: 'later', appId: LATER, role: 'master', title: 'later', at: now - 1_000 })
  const group = await everyGroup($, at)
  expect(group.center?.title).toBe('later')
  expect(titles(group)).toEqual(['billing-api', 'first', 'web-app'])

  at.list(LATER, ['later'], 'later', true)
  expect((await everyGroup($, at)).center?.title).toBe('first')
  at.list(MASTER, ['first'], 'first', true)
  const alone = await everyGroup($, at)
  expect(alone.center).toBe(null)
  expect(titles(alone)).toEqual(['billing-api', 'web-app'])
})

test('a sub-session that started others is the middle of its own group, its master around it', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: APP, role: 'master', groups: [GROUP, APP], title: 'billing-api' })
  at.publish({ id: 'master', appId: MASTER, role: 'master', title: 'platform', startedTitles: ['billing-api'] })
  at.publish({ id: 'helper', groups: [APP], title: 'helper' })
  const group = await everyGroup($, at)

  expect(group.center?.title).toBe('billing-api')
  expect(titles(group)).toEqual(['helper', 'platform'])
  expect(group.others.find(one => one.title === 'platform')?.role).toBe('master')
})

test('another sub-session that started others does not become the middle', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: APP, title: 'billing-api' })
  at.publish({ id: 'master', appId: MASTER, role: 'master', title: 'platform', startedTitles: ['billing-api', 'web-app'], at: at.clock.now() - HOUR })
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', startedTitles: ['helper'] })
  expect((await everyGroup($, at)).center?.title).toBe('platform')

  // Unless it is the one that started this session.
  at.publish({ id: 'master', appId: MASTER, role: 'master', groups: [GROUP, PEER], title: 'platform', startedTitles: ['web-app'], at: at.clock.now() - HOUR })
  at.publish({ id: OWN, appId: APP, groups: [PEER], title: 'helper' })
  expect((await everyGroup($, at)).center?.title).toBe('web-app')
})

/** This sub-session, its master, and a sibling that started a helper and was active last. */
function withBusySibling(at: Host) {
  at.publish({ id: OWN, appId: APP, title: 'billing-api', startedIn: GROUP })
  at.publish({ id: 'master', appId: MASTER, role: 'master', title: 'platform', startedTitles: ['billing-api', 'web-app'], startedIn: null, at: at.clock.now() - HOUR })
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', startedTitles: ['helper'], startedIn: GROUP })
}

test('a sibling that started others stays beside this session when their master is archived', async (_, on) => {
  const { $, at } = host(on)
  withBusySibling(at)
  at.list(MASTER, ['master'], 'platform', true)
  const group = await everyGroup($, at)

  expect(group.center).toBe(null)
  expect(titles(group)).toEqual(['billing-api', 'web-app'])
})

test('a sibling that started others stays beside this session when their master is not found', async (_, on) => {
  const { $, at } = host(on)
  withBusySibling(at)
  at.disk.remove(`${at.live}/${MASTER}.json`)
  const group = await everyGroup($, at)

  expect(group.center).toBe(null)
  expect(titles(group)).toEqual(['billing-api', 'web-app'])
})

test('a renamed sibling that started others does not become the middle', async (_, on) => {
  const { $, at } = host(on)
  withBusySibling(at)
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'shop front', startedTitles: ['helper'], startedIn: GROUP })
  expect((await everyGroup($, at)).center?.title).toBe('platform')
})

test('another master of the group that nobody started takes the middle, even under the name of a session started there', async (_, on) => {
  const { $, at } = host(on)
  const OTHER = 'local_00000000-0000-4000-8000-00000000000d'
  withBusySibling(at)
  at.list(MASTER, ['master'], 'platform', true)
  at.publish({ id: 'other', appId: OTHER, role: 'master', groups: [GROUP, OTHER], title: 'web-app', startedIn: null, at: at.clock.now() - HOUR })
  expect((await everyGroup($, at)).center?.id).toBe('other')
})

test('the middle is the session that started this one, also when it was started itself', async (_, on) => {
  const { $, at } = host(on)
  const HELPER = 'local_00000000-0000-4000-8000-00000000000d'
  at.publish({ id: OWN, appId: APP, groups: [PEER], title: 'billing-api', startedIn: PEER })
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', startedIn: GROUP, at: at.clock.now() - HOUR })
  // Started elsewhere, it has only read this group's notes.
  at.publish({ id: 'helper', appId: HELPER, role: 'master', groups: [APP, HELPER, PEER], title: 'helper', startedIn: APP })
  expect((await everyGroup($, at)).center?.title).toBe('web-app')
})

test('a file that does not say where its session was started goes by the names, an archived master\'s too', async (_, on) => {
  const { $, at } = host(on)
  withBusySibling(at)
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', startedTitles: ['helper'] })
  expect((await everyGroup($, at)).center?.title).toBe('platform')
  at.list(MASTER, ['master'], 'platform', true)
  expect((await everyGroup($, at)).center).toBe(null)
})

test('the middle is the same with and without status files', async (_, on) => {
  const { $, at } = host(on)
  withBusySibling(at)
  at.list(APP, [OWN], 'billing-api')
  at.list(MASTER, ['master'], 'platform')
  at.list(PEER, ['web'], 'web-app')
  at.transcript(OWN, BRIEF + working)
  at.transcript('master', starts(GROUP), at.clock.now() - HOUR)
  at.transcript('web', BRIEF + says('mcp__ccd_session__start_session', { title: 'helper', prompt: 'Help' }))
  const middles = async () => {
    const both = []
    for (const useFiles of [true, false]) both.push((await readGroup($, at.clock.now(), { useFiles })).center?.title)
    return both
  }
  expect(await middles()).toEqual(['platform', 'platform'])
  at.list(PEER, ['web'], 'shop front')
  expect(await middles()).toEqual(['platform', 'platform'])
  at.list(MASTER, ['master'], 'platform', true)
  expect(await middles()).toEqual([undefined, undefined])

  at.disk.remove(`${at.live}/${MASTER}.json`)
  at.disk.remove(`${at.records}/${MASTER}.json`)
  at.disk.remove(`${at.transcripts}/master.jsonl`)
  expect(await middles()).toEqual([undefined, undefined])
})

const START_HELPER = says('mcp__ccd_session__start_session', { title: 'helper', prompt: 'Help' })
const startsWeb = says('mcp__ccd_session__start_session', { title: 'web-app', prompt: 'Go' })
const report = (from: string) => prompt(`<cross-session-message from="${from}" from-name="web-app">\nDone\n</cross-session-message>`)

/** Its first prompt was the brief, 25 h ago; since a /clear it has read the group's notes and started a helper. */
function withClearedSibling(at: Host) {
  at.list(APP, [OWN], 'billing-api')
  at.list(MASTER, ['master'], 'platform')
  at.list(PEER, ['web-1', 'web-2'], 'web-app')
  at.transcript(OWN, BRIEF + working)
  at.transcript('master', starts(GROUP) + startsWeb, at.clock.now() - HOUR)
  at.transcript('web-1', BRIEF + ends, at.clock.now() - 25 * HOUR)
  at.transcript('web-2', prompt('Next') + says('Read', { file_path: `C:/notes/side-session-notes/${GROUP}/a.md` }) + START_HELPER)
}

const middlesOf = async ($: EngineInterface, at: Host) => {
  const both = []
  for (const useFiles of [true, false]) both.push((await readGroup($, at.clock.now(), { useFiles })).center?.title)
  return both
}

test('a sibling whose brief is over a day old does not become the middle', async (_, on) => {
  const { $, at } = host(on)
  withClearedSibling(at)
  expect(await middlesOf($, at)).toEqual(['platform', 'platform'])
  const web = (await everyGroup($, at)).others.find(one => one.appId === PEER)
  expect(web).toMatchObject({ id: 'web-2', startedIn: GROUP })

  at.list(MASTER, ['master'], 'platform', true)
  expect(await middlesOf($, at)).toEqual([undefined, undefined])
})

test('a sibling whose first conversation is gone goes by the names masters gave, an archived one\'s too', async (_, on) => {
  const { $, at } = host(on)
  withClearedSibling(at)
  at.disk.remove(`${at.transcripts}/web-1.jsonl`)
  expect(await middlesOf($, at)).toEqual(['platform', 'platform'])
  const web = (await everyGroup($, at)).others.find(one => one.appId === PEER)
  expect(web).toMatchObject({ id: 'web-2', startedIn: undefined })

  at.list(MASTER, ['master'], 'platform', true)
  expect(await middlesOf($, at)).toEqual([undefined, undefined])
})

test('a brief that cannot be read just now is not taken for none, and is read once when it can', async (_, on) => {
  const { $, at } = host(on)
  withClearedSibling(at)
  const head = `read ${at.transcripts}/web-1.jsonl`
  const web = (group: Group | undefined) => group?.others.find(one => one.appId === PEER)
  at.fails = call => call === head
  const { groups, first, stop } = await watch($, at)
  expect(web(first)).toMatchObject({ startedIn: undefined })

  at.fails = () => false
  await at.clock.advance(120_000)
  expect(web(groups[groups.length - 1])).toMatchObject({ startedIn: GROUP })
  expect(at.calls.filter(call => call === head)).toHaveLength(1)
  stop()
})

test('a session outside any group has nobody around it', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: 'web', title: 'web-app' })
  at.transcript(OWN, prompt('hello'))
  expect(await everyGroup($, at)).toEqual({ me: { role: 'none', groups: [] }, center: null, others: [], dots: [] })
})

test('archiving and renaming show within 30 s, and so does taking it back', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.list(PEER, ['web'], 'web-app')
  const { groups, stop } = await watch($, at)
  at.list(PEER, ['web'], 'shop front')
  await at.clock.advance(30_000)
  expect(groups.map(titles)).toEqual([['shop front']])

  at.list(PEER, ['web'], 'shop front', true)
  await at.clock.advance(30_000)
  at.list(PEER, ['web'], 'shop front')
  await at.clock.advance(30_000)
  expect(groups.slice(1).map(titles)).toEqual([[], ['shop front']])
  stop()
})

/** What the app leaves of a session it deletes: no record and no transcript, but an empty mark for each of its ids. */
function deleteSession(at: Host, appId: string, conversation: string) {
  for (const path of [`${at.records}/${appId}.json`, `${at.transcripts}/${conversation}.jsonl`]) at.disk.files.delete(path)
  for (const id of [appId.replace('local_', ''), conversation]) at.disk.put(`${at.records}/deleted_${id}`, '1798317511446')
}

test('a deleted session goes within 30 s, though its status file stays', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.list(MASTER, [OWN], 'platform')
  at.list(PEER, ['web'], 'web-app')
  const { groups, stop } = await watch($, at)
  deleteSession(at, PEER, 'web')
  await at.clock.advance(30_000)
  expect(groups.map(titles)).toEqual([[]])
  expect(titles(await everyGroup($, at))).toEqual([])
  stop()
})

test('a deleted master leaves the middle', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: APP, title: 'billing-api' })
  at.publish({ id: 'master', appId: MASTER, role: 'master', title: 'platform' })
  expect((await everyGroup($, at)).center?.title).toBe('platform')
  deleteSession(at, MASTER, 'master')
  const group = await everyGroup($, at)

  expect(group.center).toBe(null)
  expect(titles(group)).toEqual(['billing-api'])
})

test('one mark is enough, and only for the session it names', async (_, on) => {
  const { $, at } = host(on)
  const OTHER = 'local_00000000-0000-4000-8000-00000000000d'
  masterWithSub(at)
  at.publish({ id: 'docs', appId: OTHER, title: 'docs-site' })
  const byApp = `${at.records}/deleted_${PEER.replace('local_', '')}`
  at.disk.put(byApp, '1798317511446')
  expect(titles(await everyGroup($, at))).toEqual(['docs-site'])
  at.disk.remove(byApp)
  // A status file from before its app id was known has only the conversation's.
  at.disk.put(`${at.records}/deleted_docs`, '1798317511446')
  expect(titles(await everyGroup($, at))).toEqual(['web-app'])
})

test('a session the app lists again shows, whatever mark is left', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  deleteSession(at, PEER, 'web')
  at.list(PEER, ['web'], 'web-app')
  expect(titles(await everyGroup($, at))).toEqual(['web-app'])
})

test('a transcript the app left of a deleted session does not show it', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform' })
  at.transcript('web', BRIEF)
  expect((await everyGroup($, at)).others).toHaveLength(1)
  at.disk.put(`${at.records}/deleted_web`, '1798317511446')
  expect((await everyGroup($, at)).others).toEqual([])
})

test('sub-sessions quiet for over a day are left out, and the master is not', async (_, on) => {
  const { $, at } = host(on)
  const now = at.clock.now()
  at.publish({ id: OWN, appId: APP, title: 'billing-api' })
  at.publish({ id: 'master', appId: MASTER, role: 'master', title: 'platform', at: now - 3 * DAY })
  at.publish({ id: 'web', title: 'web-app', at: now - DAY - 1 })
  const group = await everyGroup($, at)

  expect(group.center?.title).toBe('platform')
  expect(titles(group)).toEqual(['billing-api'])
})

test('a sub-session that started others is left out like the rest, and its own master is not', async (_, on) => {
  const { $, at } = host(on)
  const now = at.clock.now()
  const web = { id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', startedTitles: ['helper'], startedIn: GROUP } as const
  // The master has read that sub-session's notes too, which makes both groups its own.
  at.publish({ id: OWN, appId: MASTER, role: 'master', groups: [GROUP, PEER], title: 'platform', startedTitles: ['web-app'], startedIn: null })
  at.publish({ ...web, groups: [...web.groups], startedTitles: [...web.startedTitles], at: now - 3 * DAY })
  expect(titles(await everyGroup($, at))).toEqual([])

  // Seen from that sub-session, the master is the one quiet for days.
  at.publish({ id: 'platform', appId: MASTER, role: 'master', title: 'platform', startedTitles: ['web-app'], startedIn: null, at: now - 3 * DAY })
  at.publish({ ...web, id: OWN, groups: [...web.groups], startedTitles: [...web.startedTitles] })
  at.list(PEER, [OWN], 'web-app')
  const group = await everyGroup($, at)
  expect(group.center?.title).toBe('web-app')
  expect(titles(group)).toEqual(['platform'])
})

/** This session, which started a helper, and its own master, quiet for three days. */
function underQuietMaster(at: Host, me: Partial<LiveStatus>, master: Partial<LiveStatus>) {
  at.publish({ id: OWN, role: 'master', title: 'web-app', startedTitles: ['helper'], startedIn: GROUP, ...me })
  at.publish({ id: 'master', appId: MASTER, role: 'master', title: 'platform', at: at.clock.now() - 3 * DAY, ...master })
}

test('a sub-session that started others keeps its master, though that one seems started by it', async (_, on) => {
  const { $, at } = host(on)
  underQuietMaster(at, { groups: [GROUP, PEER] }, { startedIn: PEER })
  expect(titles(await everyGroup($, at))).toEqual(['platform'])
})

test('a sub-session that started others keeps its master, though it read the notes that one was started with', async (_, on) => {
  const { $, at } = host(on)
  const ROOT = 'local_00000000-0000-4000-8000-00000000000d'
  underQuietMaster(at, { groups: [GROUP, PEER, ROOT] }, { groups: [ROOT, GROUP], startedIn: ROOT })
  for (let n = 1; n <= 12; n += 1) {
    at.publish({ id: `s${n}`, appId: `local_${n}`, title: `s${n}`, groups: [PEER], startedIn: PEER })
  }
  const group = await everyGroup($, at)
  expect(group.others).toHaveLength(12)
  expect(titles(group)).toContain('platform')
})

test('a master that got a report as its second prompt is in the middle, and nobody started it', async (_, on) => {
  const { $, at } = host(on)
  at.disk.put(`C:/cfg${hosts}/master-sessions.txt`, 'master-2\n')
  at.list(APP, [OWN], 'billing-api')
  at.list(MASTER, ['master-1', 'master-2'], 'platform')
  at.transcript(OWN, BRIEF + working)
  at.transcript('master-1', prompt('Coordinate') + report(APP) + starts(GROUP), at.clock.now() - 25 * HOUR)
  at.transcript('master-2', prompt('Next'))
  for (const useFiles of [true, false]) {
    const group = await readGroup($, at.clock.now(), { useFiles })
    expect(group.center).toMatchObject({ id: 'master-2', title: 'platform', role: 'master', startedIn: null })
    expect(titles(group)).toEqual(['billing-api'])
  }
})

test('a report that opens a later conversation of the master is not its brief', async (_, on) => {
  const { $, at } = host(on)
  at.list(PEER, [OWN], 'web-app')
  at.list(MASTER, ['master-1', 'master-2'], 'platform')
  at.transcript(OWN, BRIEF + START_HELPER)
  at.transcript('master-1', prompt('Coordinate') + starts(GROUP), at.clock.now() - 4 * DAY)
  at.transcript('master-2', report(PEER) + ends, at.clock.now() - 3 * DAY)
  for (const useFiles of [true, false]) {
    const group = await readGroup($, at.clock.now(), { useFiles })
    expect(group.center?.id).toBe(OWN)
    expect(group.others).toMatchObject([{ id: 'master-2', title: 'platform', startedIn: null }])
  }
})

test('the heads of old conversations are not read again while they stay the same', async (_, on) => {
  const { $, at } = host(on)
  withClearedSibling(at)
  at.list(MASTER, ['master-1', 'master'], 'platform')
  at.transcript('master-1', prompt('Coordinate') + ends, at.clock.now() - 3 * DAY)
  const { stop } = await watch($, at)
  await at.clock.advance(60_000)
  expect(at.calls.filter(call => /^read .*(web|master)-1/.test(call))).toEqual([])
  stop()
})

test('a sub-session is no master of its own, though its brief is gone and its notes were read', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: MASTER, role: 'master', groups: [GROUP, PEER], title: 'platform', startedTitles: ['web-app'], startedIn: null })
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', at: at.clock.now() - 3 * DAY })
  expect(titles(await everyGroup($, at))).toEqual([])
})

test('a master that started a session under its own name was not started by itself', async (_, on) => {
  const { $, at } = host(on)
  const OTHER = 'local_00000000-0000-4000-8000-00000000000d'
  at.publish({ id: OWN, appId: APP, title: 'billing-api', startedIn: GROUP })
  at.publish({ id: 'other', appId: OTHER, role: 'master', groups: [GROUP, OTHER], title: 'other', startedTitles: ['other'] })
  expect((await everyGroup($, at)).center?.title).toBe('other')
})

test('a master quiet for days, whose status file was cleaned up, is still the middle', async (_, on) => {
  const { $, at } = host(on)
  at.list(MASTER, [OWN], 'platform')
  at.transcript(OWN, starts(GROUP) + ends, at.clock.now() - 3 * DAY)
  at.publish({ id: 'web', title: 'web-app' })
  const group = await everyGroup($, at)

  expect(group.center).toMatchObject({ id: OWN, title: 'platform' })
  expect(titles(group)).toEqual(['web-app'])
})

test('of more than 12 the most recently active stay', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  for (let n = 1; n <= 14; n += 1) {
    at.publish({ id: `s${n}`, appId: `local_${n}`, title: `s${n}`, at: at.clock.now() - n * 60_000 })
  }
  const group = await everyGroup($, at)

  expect(group.center?.title).toBe('platform')
  expect(titles(group)).toEqual(['web-app', ...Array.from({ length: 11 }, (_one, n) => `s${n + 1}`)].sort())
})

test('a sub-session that started others gives way to 12 that were active later', async (_, on) => {
  const { $, at } = host(on)
  const now = at.clock.now()
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform', startedIn: null })
  at.publish({ id: 'web', role: 'master', groups: [GROUP, PEER], title: 'web-app', startedIn: GROUP, at: now - HOUR })
  for (let n = 1; n <= 12; n += 1) {
    at.publish({ id: `s${n}`, appId: `local_${n}`, title: `s${n}`, startedIn: GROUP, at: now - n * 60_000 })
  }
  expect(titles(await everyGroup($, at))).toEqual(Array.from({ length: 12 }, (_one, n) => `s${n + 1}`).sort())
})

test('two sessions of one name are two', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.publish({ id: 'twin', appId: APP, title: 'web-app' })
  expect((await everyGroup($, at)).others.map(one => one.id).sort()).toEqual(['twin', 'web'])
})

test('after a /clear a session keeps its place under its new conversation', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  const { groups, stop } = await watch($, at)
  at.sessionId = 'own-conversation-2'
  at.publish({ id: 'own-conversation-2', appId: MASTER, role: 'master', title: 'platform' })
  await at.clock.advance(1_000)

  expect(groups[groups.length - 1]?.center?.id).toBe('own-conversation-2')
  stop()
})

// ---------- sessions without a status file ----------

test('a session with no status file comes from its transcript, read once and then every 30 s', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform' })
  at.publish({ id: 'web', title: 'web-app' })
  at.list(APP, ['billing'], 'billing-api')
  at.list(PEER, ['web'], 'web-app')
  at.transcript('billing', BRIEF + working)
  at.transcript('web', BRIEF + working)
  const { groups, first, stop } = await watch($, at)
  expect(titles(first)).toEqual(['billing-api', 'web-app'])
  const billing = first?.others.find(one => one.id === 'billing')
  expect(billing).toMatchObject({ appId: APP, state: 'working', steps: [{ content: 'Add export' }] })

  at.transcript('billing', BRIEF + working + ends)
  at.transcript('web', BRIEF + working + ends)
  await at.clock.advance(29_500)
  expect(at.calls.filter(one => one.includes('/projects'))).toEqual([])
  await at.clock.advance(500)
  expect(groups.map(group => group.others.find(one => one.id === 'billing')?.state)).toEqual(['idle'])
  // The one that has a file is never read from its transcript.
  expect(at.calls.filter(one => one.startsWith(`read ${at.transcripts}/web`))).toEqual([])
  stop()
})

test('a master without a status file knows the sessions it started by their titles', async (_, on) => {
  const { $, at } = host(on)
  at.list(MASTER, [OWN], 'platform')
  at.transcript(OWN, says('mcp__ccd_session__start_session', { title: 'billing-api', prompt: 'Go' }))
  const { groups, first, stop } = await watch($, at)
  expect(first?.center?.id).toBe(OWN)
  at.publish({ id: 'billing', appId: APP, groups: ['local_unheard-of'], title: 'billing-api' })
  await at.clock.advance(1_000)

  expect(groups.map(titles)).toEqual([['billing-api']])
  stop()
})

test('a session has one place, and its status file wins over its transcript', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.list(APP, ['billing-0', 'billing'], 'billing-api')
  at.transcript('billing', BRIEF + working)
  const { groups, first, stop } = await watch($, at)
  expect(first?.others.find(one => one.appId === APP)?.state).toBe('working')

  // Its file still names the conversation before the /clear.
  at.publish({ id: 'billing-0', appId: APP, title: 'billing-api', state: 'waiting', why: 'approval' })
  await at.clock.advance(31_000)
  expect(groups.map(group => group.others.filter(one => one.appId === APP).map(one => one.state))).toEqual([['waiting']])
  stop()
})

test('this session and its master are found without status files too', async (_, on) => {
  const { $, at } = host(on)
  at.list(APP, [OWN], 'billing-api')
  at.list(MASTER, ['master'], 'platform')
  at.transcript(OWN, BRIEF + working)
  at.transcript('master', starts(GROUP), at.clock.now() - 3 * DAY)
  const group = await everyGroup($, at)

  expect(group.me.role).toBe('sub')
  expect(group.center).toMatchObject({ title: 'platform', role: 'master', appId: MASTER })
  expect(titles(group)).toEqual(['billing-api'])
})

test('a sub-session that started others finds its master without a status file as well', async (_, on) => {
  const { $, at } = host(on)
  at.list(APP, [OWN], 'billing-api')
  at.list(MASTER, ['master'], 'platform')
  at.transcript(OWN, BRIEF + says('mcp__ccd_session__start_session', { title: 'helper', prompt: 'Help' }))
  at.transcript('master', starts(GROUP), at.clock.now() - 3 * DAY)
  at.publish({ id: 'helper', groups: ['local_unheard-of'], title: 'helper' })
  const group = await everyGroup($, at)

  expect(group.center).toMatchObject({ id: OWN, role: 'master' })
  expect(titles(group)).toEqual(['helper', 'platform'])
})

test('with useFiles off nothing is read from the live folder', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: 'web', title: 'left over', state: 'working' })
  at.list(MASTER, [OWN], 'platform')
  at.list(PEER, ['web'], 'web-app')
  at.transcript(OWN, starts(GROUP) + ends)
  at.transcript('web', BRIEF + working + ends)
  const group = await readGroup($, at.clock.now(), { useFiles: false })

  expect(at.calls.filter(one => one.includes(at.live))).toEqual([])
  expect(group.center).toMatchObject({ id: OWN, title: 'platform', state: 'idle' })
  expect(group.others).toMatchObject([{ id: 'web', title: 'web-app', state: 'idle', at: at.clock.now() }])
})

test('a transcript says which group its session was started into', async (_, on) => {
  const { $, at } = host(on)
  at.list(MASTER, [OWN], 'platform')
  at.list(PEER, ['web'], 'web-app')
  at.transcript(OWN, starts(GROUP) + ends)
  at.transcript('web', BRIEF + working + ends)
  const group = await readGroup($, at.clock.now(), { useFiles: false })
  expect([group.center?.startedIn, group.others[0]?.startedIn]).toEqual([null, GROUP])
})

// ---------- after the pane was off ----------

test('a file from before the pane was turned on does not count, until its session writes again', async (_, on) => {
  const { $, at } = host(on)
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform' })
  at.publish({ id: 'web', title: 'web-app', state: 'waiting', why: 'approval' })
  at.list(PEER, ['web'], 'web-app')
  at.transcript('web', BRIEF + working + ends)
  await at.clock.advance(1_000)
  at.store.paneOnAt = at.clock.now()
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform' })
  expect((await everyGroup($, at)).others).toMatchObject([{ title: 'web-app', state: 'idle', why: null }])

  const { groups, first, stop } = await watch($, at)
  expect(first?.others).toMatchObject([{ title: 'web-app', state: 'idle', why: null }])
  at.publish({ id: 'web', title: 'web-app', state: 'waiting', why: 'question' })
  await at.clock.advance(1_000)
  expect(groups.map(group => group.others[0]?.why)).toEqual(['question'])
  stop()
})

test('a pane that stayed open while others were turned off and on drops the old files as well', async (_, on) => {
  const { $, at } = host(on)
  masterWithSub(at)
  at.publish({ id: 'web', title: 'web-app', state: 'waiting', why: 'approval' })
  at.list(PEER, ['web'], 'web-app')
  at.transcript('web', BRIEF + working + ends)
  const { groups, first, stop } = await watch($, at)
  expect(first?.others[0]?.why).toBe('approval')

  // Off and on again between two reads of the setting.
  await at.clock.advance(1_000)
  at.store.paneOnAt = at.clock.now()
  at.publish({ id: OWN, appId: MASTER, role: 'master', title: 'platform' })
  await at.clock.advance(5_000)
  expect(groups.map(group => group.others[0]?.state)).toEqual(['idle'])
  stop()
})
