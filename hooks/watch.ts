// Follows this session's group for a visible pane: the status files of its
// sessions, and the transcripts of those that publish none.
//
// While the pane is not shown it asks only whether it is, and touches no file.
import type { EngineInterface } from 'claude-code'

import type { LiveStatus, Me } from '../types'
import { GLIDE_MS, type Dot } from './diagram'
import { fromTranscript, inGroup, parseStatus, settle } from './live'
import { liveFileName } from './publish'
import { liveDir, readUnpublished, type AppSessions, type Self } from './sessions'
import { readSettings } from './settings'

export const PANE = 'sub-sessions'

/** `center` is null while no master is known, or when it is archived, and outside any group. */
export type Group = { me: Me; center: LiveStatus | null; others: LiveStatus[]; dots: Dot[] }

/** How often a pane is looked at, and while it is shown, its group's files. */
const CHECK_MS = 500
/** How often the app's records and the transcripts are read: archiving, renaming, sessions without a file. */
const RECORDS_MS = 30_000
/** A file that cannot be read whole is tried at this many checks: then it is not one being written. */
const MAX_TRIES = 20
/** A message older than this, when first seen, sets off no dot. */
const MESSAGE_FRESH_MS = 5_000
/** A sub-session quiet for longer is left out. */
const QUIET_MS = 24 * 60 * 60_000
/** Nodes around the middle. */
const MAX_OTHERS = 12

// ---------- the pane ----------

/**
 * Runs `look` while the pane is shown, at once and then twice a second, one at
 * a time. No event tells of a pane going behind another tab or off screen, so
 * the app is asked. `whenClosed` hears that the pane is not open at all.
 */
export function whileShown(
  $: EngineInterface,
  look: () => Promise<void>,
  whenClosed: () => void = () => undefined,
): { stop: () => void } {
  let isStopped = false
  let isLooking = false
  const check = async () => {
    if (isLooking) return
    isLooking = true
    try {
      const pane = (await $.ui.panes()).find(one => one.id === PANE)
      if (isStopped) return
      if (pane === undefined) whenClosed()
      else if (pane.isShown) await look()
    } catch {
      // The next check tries again.
    } finally {
      isLooking = false
    }
  }
  const timer = $.clock.every(CHECK_MS, () => void check())
  void check()

  return {
    stop: () => {
      isStopped = true
      timer.cancel()
    },
  }
}

// ---------- reading ----------

/** A status file as last read: `status` is the last good one, `tries` how often what is there now was unreadable. */
type LiveFile = { mtimeMs: number; size: number; tries: number; status: LiveStatus | null }

/** A session as it stands: `activeAt` is when it last did something. */
type Seen = { status: LiveStatus; activeAt: number }

/** What is known from the app's records and the transcripts. */
type Records = {
  readAt: number
  self: Self
  /** By conversation id and by app id. */
  titles: Map<string, string>
  archived: Set<string>
  unpublished: Seen[]
}

/** What one reader keeps from check to check. */
type Reader = {
  files: Map<string, LiveFile>
  records: Records | null
  /** Messages that set off a dot, and when they were sent. */
  sent: Map<string, number>
  dots: Dot[]
}
const newReader = (): Reader => ({ files: new Map(), records: null, sent: new Map(), dots: [] })

/** Lists the live folder, and reads the files that changed. A file or a call that fails leaves what was known. */
async function readFiles($: EngineInterface, files: Reader['files']) {
  const dir = await liveDir($)
  const entries = await $.fs.list(dir).catch(() => null)
  if (entries === null) return
  const names = new Set(entries.map(entry => entry.name))
  for (const name of files.keys()) if (!names.has(name)) files.delete(name)
  for (const { name, kind, mtimeMs, size } of entries) {
    if (kind !== 'file' || !name.endsWith('.json')) continue
    const kept = files.get(name)
    const isSame = kept?.mtimeMs === mtimeMs && kept.size === size
    const tries = isSame ? kept.tries : 0
    if (isSame && (tries === 0 || tries >= MAX_TRIES)) continue
    const status = parseStatus(await $.fs.read(`${dir}/${name}`).catch(() => ''))
    if (status === null) files.set(name, { mtimeMs, size, tries: tries + 1, status: kept?.status ?? null })
    // A copy under another name is not a session's file.
    else files.set(name, { mtimeMs, size, tries: 0, status: liveFileName(status) === name ? status : null })
  }
}

async function readRecords($: EngineInterface, now: number, published: LiveStatus[]): Promise<Records> {
  const { self, app, sessions } = await readUnpublished($, now, published)

  return {
    readAt: now,
    self,
    ...namesIn(app),
    unpublished: sessions.map(({ view, appId, activeAt }) => ({
      // Found through this session's groups, which the transcript's view does not name.
      status: { ...fromTranscript(view, appId), groups: self.groups, at: now },
      activeAt,
    })),
  }
}

function namesIn(app: AppSessions): Pick<Records, 'titles' | 'archived'> {
  const titles = new Map<string, string>()
  const archived = new Set<string>()
  for (const [id, { appId, title }] of app.nameOf) {
    for (const key of [id, appId]) {
      titles.set(key, title)
      if (app.archived.has(id)) archived.add(key)
    }
  }

  return { titles, archived }
}

// ---------- who is in the group ----------

const keyOf = (status: LiveStatus) => status.appId || status.id

const isSameSession = (a: { id: string; appId: string }, b: { id: string; appId: string }) =>
  (a.appId !== '' && a.appId === b.appId) || a.id === b.id

const newestFirst = (a: Seen, b: Seen) => b.activeAt - a.activeAt

/** Each session once: its status file before its transcript, a newer file before an older one. */
function sessionsOf(reader: Reader): Seen[] {
  const published = [...reader.files.values()]
    .flatMap(({ status }) => (status === null ? [] : [{ status, activeAt: status.at }]))
    .sort(newestFirst)
  const all: Seen[] = []
  for (const one of [...published, ...(reader.records?.unpublished ?? [])]) {
    if (!all.some(kept => isSameSession(kept.status, one.status))) all.push(one)
  }

  return all
}

/** The master a sub-session answers to: of several, the one active most recently. */
function masterOf(me: Self, masters: Seen[]): Seen | undefined {
  const isMine = ({ status }: Seen) => me.groups.includes(status.appId) || status.startedTitles.includes(me.title)
  // A sub-session that started others is a master as well, but not of its siblings.
  const isSibling = (one: Seen) =>
    !isMine(one) && masters.some(other => other !== one && other.status.startedTitles.includes(one.status.title))
  const newest = [...masters].sort(newestFirst)

  return newest.find(one => !isSibling(one)) ?? newest[0]
}

/** The group around the session `ownId`, without its dots. */
function groupOf(reader: Reader, ownId: string, now: number): Omit<Group, 'dots'> {
  const { records } = reader
  const all = sessionsOf(reader)
  const ownAppId = records?.self.appId ?? ''
  const own = all.find(({ status }) => isSameSession(status, { id: ownId, appId: ownAppId }))
  // Its own file is newer than the records; a transcript's view says less than they do.
  const me: Self | undefined = own && !records?.unpublished.includes(own) ? own.status : records?.self
  if (me === undefined || me.role === 'none') return { me: { role: 'none', groups: [] }, center: null, others: [] }

  const isListed = ({ status }: Seen) =>
    !records?.archived.has(status.id) && !records?.archived.has(status.appId)
  const around = all.filter(one => one !== own && isListed(one) && inGroup(me, one.status))
  if (own && isListed(own)) around.push(own)
  const middle = me.role === 'master' ? own : masterOf(me, around.filter(one => one !== own && one.status.role === 'master'))

  // This session and the masters stay however long they are quiet.
  const isKept = (one: Seen) => one === own || one.status.role === 'master'
  const others = around
    .filter(one => one !== middle && (isKept(one) || now - one.activeAt <= QUIET_MS))
    .sort((a, b) => Number(isKept(b)) - Number(isKept(a)) || newestFirst(a, b))
    .slice(0, MAX_OTHERS)
    // An order of their own: who was active last changes with every sign of life.
    .sort((a, b) => (keyOf(a.status) < keyOf(b.status) ? -1 : 1))
  const shown = ({ status }: Seen): LiveStatus => ({
    ...settle(status, now),
    // The app knows a new name first.
    title: records?.titles.get(status.id) || records?.titles.get(status.appId) || status.title,
  })

  return {
    me: { role: me.role, groups: me.groups },
    center: middle && around.includes(middle) ? shown(middle) : null,
    others: others.map(shown),
  }
}

// ---------- dots ----------

/** Sets off a dot for each message not seen before, and answers whether there was one. */
function addDots(reader: Reader, members: LiveStatus[], now: number): boolean {
  reader.dots = reader.dots.filter(dot => now - dot.at < GLIDE_MS)
  for (const [key, at] of reader.sent) if (now - at > MESSAGE_FRESH_MS) reader.sent.delete(key)
  let isAny = false
  for (const from of members) {
    for (const { id, direction, peer, at } of from.messages) {
      const key = `${keyOf(from)}/${id}`
      if (direction !== 'sent' || peer === '' || now - at > MESSAGE_FRESH_MS || reader.sent.has(key)) continue
      const to = members.find(one => one.appId === peer)
      if (to === undefined || to === from) continue
      reader.sent.set(key, at)
      isAny = true
      // One that follows while a dot is on its way travels with it.
      const underway = reader.dots.find(dot => dot.from === from.id && dot.to === to.id)
      if (underway) reader.dots = reader.dots.map(dot => (dot === underway ? { ...dot, count: dot.count + 1 } : dot))
      else reader.dots = [...reader.dots, { from: from.id, to: to.id, count: 1, at: now }]
    }
  }

  return isAny
}

// ---------- one read, and following ----------

/** What a pane would draw differently: not the times, nor messages sent, which show as dots. */
const drawnPart = ({ me, center, others }: Omit<Group, 'dots'>) => {
  const part = (status: LiveStatus) => ({
    ...status,
    at: 0,
    messages: status.messages.filter(one => one.direction === 'received'),
  })

  return JSON.stringify([me, center && part(center), others.map(part)])
}

/** The group now, from what the reader knows. */
function groupNow(reader: Reader, ownId: string, now: number): { group: Group; hasNewDot: boolean } {
  const people = groupOf(reader, ownId, now)
  const hasNewDot = addDots(reader, people.center ? [people.center, ...people.others] : people.others, now)

  return { group: { ...people, dots: reader.dots }, hasNewDot }
}

const publishedIn = (reader: Reader) =>
  [...reader.files.values()].flatMap(({ status }) => (status === null ? [] : [status]))

/** One full read, for /subs and a pane's first draw. `useFiles` is off when nobody writes files. */
export async function readGroup(
  $: EngineInterface,
  now: number,
  { useFiles }: { useFiles: boolean },
): Promise<Group> {
  const reader = newReader()
  if (useFiles) await readFiles($, reader.files)
  reader.records = await readRecords($, now, publishedIn(reader))

  return groupNow(reader, await $.session.id(), now).group
}

/** Follows the group while the pane is shown, and tells of each change that would be drawn. */
export function watchGroup($: EngineInterface, onChange: (group: Group) => void): { stop: () => void } {
  const reader = newReader()
  let drawn = ''
  let isStopped = false
  const watcher = whileShown($, async () => {
    if (!(await readSettings($)).pane) return
    await readFiles($, reader.files)
    const startedAt = await $.clock.now()
    if (reader.records === null || startedAt - reader.records.readAt >= RECORDS_MS) {
      const last = reader.records
      reader.records = await readRecords($, startedAt, publishedIn(reader)).catch(
        () => last && { ...last, readAt: startedAt },
      )
    }
    const ownId = await $.session.id()
    // Read again: a dot sets off when it is seen, not when a slow read began.
    const { group, hasNewDot } = groupNow(reader, ownId, await $.clock.now())
    const part = drawnPart(group)
    if (isStopped || (part === drawn && !hasNewDot)) return
    drawn = part
    onChange(group)
  })

  return {
    stop: () => {
      isStopped = true
      watcher.stop()
    },
  }
}
