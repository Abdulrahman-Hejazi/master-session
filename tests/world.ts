// What the tests stand on instead of a real session: a disk, a clock, a store
// and one session, all in memory.
import type { UiPane } from 'claude-code'
import { mock, type MockClock, type test } from 'claude-code/testing'

import type { LiveStatus } from '../types'

export type Body = Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>
export type Engine = Parameters<Body>[0]
export type On = Parameters<Body>[1]

export const T0 = Date.parse('2026-12-05T12:00:00Z')
export const HOUR = 60 * 60_000
export const PROJECT = 'C:/cfg/projects/shop'
export const RECORDS = 'C:/app/Claude-Data/claude-code-sessions/org/account'
export const LIVE = 'C:/cfg/master-session-live'
export const REGISTRY = 'C:/cfg/master-sessions.txt'
/** The master's app id, which is also the id of the group it starts. */
export const GROUP = 'local_00000000-0000-4000-8000-00000000000a'
export const APP = 'local_00000000-0000-4000-8000-00000000000b'
export const PEER = 'local_00000000-0000-4000-8000-00000000000c'
export const MASTER_FILE = `${PROJECT}/master-conversation.jsonl`

/** The engine hands a hook the path as Windows spells it. */
export const slashes = (path: string) => path.replace(/\\/g, '/')
export const row = (value: unknown) => `${JSON.stringify(value)}\n`
export const prompt = (content: string) => row({ type: 'user', message: { content } })
export const says = (name: string, input: unknown, stop = 'tool_use') =>
  row({
    type: 'assistant',
    timestamp: '2026-12-05T11:00:00Z',
    message: { stop_reason: stop, content: [{ type: 'tool_use', name, input }] },
  })
export const ends = row({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } })
/** What a master's brief says, in its own transcript and as the first prompt of the sub-session. */
export const notes = (group: string) => `Shared notes folder for this group of sessions: C:\\notes\\side-session-notes\\${group}`
export const BRIEF = prompt(notes(GROUP))
export const starts = (group: string) => says('mcp__ccd_session__start_session', { title: 'billing-api', prompt: notes(group) })
/** The prompt another session's message makes. */
export const report = (from: string, text = 'Done') =>
  prompt(`Another Claude session sent a message:\n<cross-session-message from="${from}" from-name="web-app">\n${text}\n</cross-session-message>`)
export const record = (conversations: string[], title: string) =>
  JSON.stringify({ cliSessionId: conversations[conversations.length - 1], priorCliSessionIds: conversations.slice(0, -1), title })
export const status = (over: Partial<LiveStatus>): LiveStatus => ({
  v: 1,
  id: 'old-conversation',
  appId: PEER,
  role: 'sub',
  groups: [GROUP],
  startedTitles: [],
  title: 'web-app',
  cwd: 'D:/code/web',
  state: 'idle',
  why: null,
  steps: [],
  finished: [],
  files: [],
  agents: [],
  messages: [],
  context: null,
  tookMs: null,
  at: T0 - 30 * HOUR,
  ...over,
})

type Entry = { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }

/** A disk in memory, which answers as `$.fs` does and rejects what is not on it. */
export function fakeDisk(clock: MockClock) {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const fileAt = (path: string) => {
    const file = files.get(slashes(path))
    if (!file) throw new Error('ENOENT')
    return file
  }

  return {
    files,
    put: (path: string, text: string, mtimeMs = clock.now()) => void files.set(path, { text, mtimeMs }),
    list(path: string): Entry[] {
      const names = new Map<string, Entry>()
      for (const [one, file] of files) {
        if (!one.startsWith(`${slashes(path)}/`)) continue
        const [name = '', ...deeper] = one.slice(path.length + 1).split('/')
        names.set(name, {
          name,
          kind: deeper.length > 0 ? 'dir' : 'file',
          size: file.text.length,
          mtimeMs: file.mtimeMs,
          isLink: false,
        })
      }
      if (names.size === 0) throw new Error('ENOENT')
      return [...names.values()]
    },
    stat(path: string) {
      const file = fileAt(path)
      return { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false }
    },
    read(path: string, { offset = 0, length }: { offset?: number; length?: number } = {}) {
      return fileAt(path).text.slice(offset, length === undefined ? undefined : offset + length)
    },
    remove(path: string) {
      if (!files.delete(slashes(path))) throw new Error('ENOENT')
    },
  }
}

/** Everything beneath the plugin, in memory: a disk, a clock, a store and one session. */
export function world(on: On, options: { pane?: boolean; files?: Record<string, string> } = {}) {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { CLAUDE_CONFIG_DIR: 'C:/cfg', LOCALAPPDATA: 'C:/app' })
  const drive = fakeDisk(clock)
  const { files: disk, put } = drive
  const at = {
    clock,
    disk,
    put,
    session: { id: 'conversation-1', state: { status: 'idle' } as { status: 'busy' | 'waiting' | 'idle' } },
    /** The settings, which running sessions share: another one changes them here. */
    store: (options.pane === undefined ? {} : { pane: options.pane }) as Record<string, unknown>,
    isStoreBroken: false,
    /** What was written to the live folder, oldest first. */
    writes: [] as { path: string; text: string; at: number }[],
    /** When a write to the live folder was asked for, landed or not. */
    tries: [] as number[],
    isDiskBroken: false,
    isFolderLost: false,
    listTakesMs: 0,
    writeTakesMs: 0,
    isDelivered: true,
    /** Every file call, oldest first. */
    fsCalls: [] as string[],
    /** The plugin's open panes, as the app lists them. */
    panes: [] as UiPane[],
    /** Whether a surface is attached that places panes: the mobile app is none. */
    isPlacing: true,
    /** Whether a pane that opens is on show, or a tab behind another. */
    isOpenedShown: true,
    /** How often the plugin opened one, closed since or not. */
    opens: 0,
    /** How often the plugin asked for them. */
    paneChecks: 0,
    agents: [] as unknown[],
    /** Runs before the subagents are answered, which a write asks for while it puts its status together. */
    whenAgentsAsked: async () => undefined as void,
    toolResult: { result: 'ok' } as Record<string, unknown>,
    last: () => JSON.parse(at.writes[at.writes.length - 1]?.text ?? 'null') as LiveStatus,
  }
  for (const [path, text] of Object.entries(options.files ?? {})) put(path, text)

  on('store.get', (_, e) => ({ value: at.store[e.key] }) as never)
  on('store.set', (_, e) => {
    if (at.isStoreBroken) throw new Error('locked')
    at.store[e.key] = e.value
    return { value: undefined }
  })
  on('session.id', () => ({ value: at.session.id }))
  on('session.cwd', () => {
    if (at.isFolderLost) throw new Error('ENOENT')
    return { value: 'D:/code/shop' }
  })
  on('session.info', () => ({
    value: { transcriptPath: `${PROJECT}/${at.session.id}.jsonl`, state: at.session.state },
  }))
  on('agent.list', async () => {
    await at.whenAgentsAsked()
    return { value: at.agents as never }
  })
  on('command.register', () => ({ value: undefined }) as never)
  on('ui.open', (_, e) => {
    at.opens += 1
    if (!at.isPlacing) return { value: { isPlaced: false as const, reason: 'no surface places panes' } }
    at.panes = [
      ...at.panes.filter(pane => pane.id !== e.id),
      { id: e.id, title: e.title ?? e.id, isShown: at.isOpenedShown, isFocused: false, isPlaced: true },
    ]
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', (_, e) => {
    at.panes = at.panes.filter(pane => pane.id !== e.id)
    return { value: undefined }
  })
  on('ui.panes', () => {
    at.paneChecks += 1
    return { value: at.panes }
  })
  on('fs.list', async (_, e) => {
    at.fsCalls.push(`list ${slashes(e.path)}`)
    if (at.listTakesMs > 0) await clock.sleep(at.listTakesMs)
    return { value: drive.list(e.path) }
  })
  on('fs.stat', (_, e) => {
    at.fsCalls.push(`stat ${slashes(e.path)}`)
    return { value: drive.stat(e.path) }
  })
  on('fs.read', (_, e) => {
    at.fsCalls.push(`read ${slashes(e.path)}`)
    return { value: drive.read(e.path, e) }
  })
  on('fs.write', async (_, e) => {
    const path = slashes(e.path)
    if (path.startsWith(LIVE)) {
      at.tries.push(clock.now())
      if (at.writeTakesMs > 0) await clock.sleep(at.writeTakesMs)
      if (at.isDiskBroken) throw new Error('EBUSY')
      at.writes.push({ path, text: e.text, at: clock.now() })
    }
    put(path, e.text)
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    drive.remove(e.path)
    return { value: undefined }
  })

  // The engine's own end of each observed event.
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.send', () =>
    at.isDelivered ? { isDelivered: true as const } : { isDelivered: false as const, reason: 'Nobody by that name' },
  )
  on('session.receive', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('tool.call', () => at.toolResult as never)
  on('classic.SessionStart', () => ({}))

  return at
}

/** A sub-session whose app record and first prompt are on disk, and its master's transcript. */
export const SUB = {
  [`${PROJECT}/conversation-1.jsonl`]: BRIEF,
  [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'billing-api'),
  [`${RECORDS}/${GROUP}.json`]: record(['master-conversation'], 'platform'),
  [MASTER_FILE]: starts(GROUP),
}
