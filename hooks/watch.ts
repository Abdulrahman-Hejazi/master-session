// Follows this session's group for a visible pane: the status files of its
// sessions, and the transcripts of those that publish none.
//
// While the pane is not shown it asks only whether it is, and touches no file.
import type { EngineInterface } from 'claude-code'

import type { Dot, Group, LiveStatus, Me } from '../types'
import { modeNow } from './crew-mode'
import { MAX_OTHERS, crewNow, keyOf, withCrew, type Crew } from './crew-view'
import { GLIDE_MS } from './diagram'
import { LOAD_MS } from './frames'
import { fromTranscript, inGroup, isAgent, parseStatus, settle } from './live'
import { liveFileName } from './publish'
import { liveDir, readUnpublished, type AppSessions, type Self, type Started } from './sessions'
import { readSettings, type Settings } from './settings'

export type { Group }

export const PANE = 'sub-sessions'

/** How often a pane is looked at, and while it is shown, its group's files. */
const CHECK_MS = 500
/** How often the app's records and the transcripts are read: archiving, deleting, renaming, sessions without a file. */
const RECORDS_MS = 30_000
/** A file that cannot be read whole is tried at this many checks: then it is not one being written. */
const MAX_TRIES = 20
/** A message older than this, when first seen, sets off no dot. */
const MESSAGE_FRESH_MS = 5_000
/** But one to a session that is still starting waits this long for it. */
const STARTING_MS = 30_000
/** A dot sets off this long after it was seen: by then the drawing with it is on show, even behind another. */
export const DOT_WAIT_MS = 2 * LOAD_MS
/** How long a dot stays with the group. */
export const DOT_MS = DOT_WAIT_MS + GLIDE_MS
/** A sub-session quiet for longer is left out. */
const QUIET_MS = 24 * 60 * 60_000

// ---------- the pane ----------

/**
 * Runs `look` while the pane is shown, at once and then twice a second, one at
 * a time. No event tells of a pane going behind another tab or off screen, so
 * the app is asked. `whenClosed` hears that the pane is not open at all, and
 * `whenOpen`, before each look, that it is, shown or not.
 */
export function whileShown(
  $: EngineInterface,
  look: () => Promise<void>,
  whenClosed: () => void = () => undefined,
  whenOpen: (isShown: boolean) => void | Promise<void> = () => undefined,
): { stop: () => void } {
  let isStopped = false
  let isLooking = false
  const check = async () => {
    if (isLooking) return
    isLooking = true
    try {
      const pane = (await $.ui.panes()).find(one => one.id === PANE)
      if (isStopped) return
      if (pane === undefined) return whenClosed()
      await whenOpen(pane.isShown)
      if (!isStopped && pane.isShown) await look()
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
  /** The archived and the deleted ones, whose status files stay behind. */
  hidden: Set<string>
  unpublished: Seen[]
  started: Started[]
}

/** What one reader keeps from check to check. */
type Reader = {
  files: Map<string, LiveFile>
  /** When the pane was last turned on: a status from before does not count. */
  paneOnAt: number
  records: Records | null
  /** Messages that set off a dot, under each id of their sender, and when they were sent. */
  sent: Map<string, number>
  /** Fresh messages whose receiver is not there yet, by the same ids. */
  unmet: Map<string, number>
  dots: Dot[]
}
const newReader = (): Reader => ({ files: new Map(), paneOnAt: 0, records: null, sent: new Map(), unmet: new Map(), dots: [] })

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
  const { self, app, sessions, started } = await readUnpublished($, now, published)

  return {
    readAt: now,
    self,
    ...namesIn(app),
    started,
    unpublished: sessions.map(({ view, appId, startedIn, activeAt }) => ({
      // Found through this session's groups, which the transcript's view does not name.
      status: { ...fromTranscript(view, appId, startedIn), groups: self.groups, at: now },
      activeAt,
    })),
  }
}

function namesIn(app: AppSessions): Pick<Records, 'titles' | 'hidden'> {
  const titles = new Map<string, string>()
  const hidden = new Set(app.deleted)
  for (const [id, { appId, title }] of app.nameOf) {
    for (const key of [id, appId]) {
      titles.set(key, title)
      if (app.archived.has(id)) hidden.add(key)
    }
  }

  return { titles, hidden }
}

// ---------- who is in the group ----------

const isSameSession = (a: { id: string; appId: string }, b: { id: string; appId: string }) =>
  (a.appId !== '' && a.appId === b.appId) || a.id === b.id

const newestFirst = (a: Seen, b: Seen) => b.activeAt - a.activeAt

/** The status files that count. */
const publishedIn = ({ files, paneOnAt }: Reader): LiveStatus[] =>
  [...files.values()].flatMap(({ status }) => (status === null || status.at < paneOnAt ? [] : [status]))

/** Each session once: its status file before its transcript, a newer file before an older one. */
function sessionsOf(reader: Reader): Seen[] {
  const published = publishedIn(reader)
    .map(status => ({ status, activeAt: status.at }))
    .sort(newestFirst)
  const all: Seen[] = []
  for (const one of [...published, ...(reader.records?.unpublished ?? [])]) {
    if (!all.some(kept => isSameSession(kept.status, one.status))) all.push(one)
  }

  return all
}

/** A session's name: the app knows a new one first. */
const titleOf = (status: LiveStatus, records: Records | null) =>
  records?.titles.get(status.id) || records?.titles.get(status.appId) || status.title

/** Whether another session started one of this name: all there is to go by when its brief is not known. */
function isNamedByOther(status: LiveStatus, all: Seen[], records: Records | null): boolean {
  const names = [status.title, records?.titles.get(keyOf(status))]
  const starters = [
    ...all.map(one => ({ id: one.status.id, appId: one.status.appId, titles: one.status.startedTitles })),
    ...(records?.started ?? []),
  ]

  return starters.some(one => !isSameSession(one, status) && one.titles.some(title => names.includes(title)))
}

/**
 * Whether a master stands above the group: the one that started this session,
 * whose app id is the group's, or one that was not started itself.
 */
function isAbove(me: Self, { status }: Seen, all: Seen[], records: Records | null): boolean {
  if (status.role !== 'master') return false
  const { appId, startedIn } = status
  if (appId !== '' && appId === me.startedIn) return true
  const wasStarted = startedIn === undefined ? isNamedByOther(status, all, records) : startedIn !== null
  if (!wasStarted) return true

  // Without this session's brief, its groups tell, though they hold others than its starter's.
  return me.startedIn === undefined && me.groups.includes(appId) && !me.groups.includes(startedIn ?? '')
}

/** The group around the session `ownId`, without its dots, and with at most `max` others. */
function groupOf(reader: Reader, ownId: string, now: number, max: number): Omit<Group, 'dots'> {
  const { records } = reader
  const all = sessionsOf(reader)
  const ownAppId = records?.self.appId ?? ''
  const own = all.find(({ status }) => isSameSession(status, { id: ownId, appId: ownAppId }))
  // Its own file is newer than the records; a transcript's view says less than they do.
  const me: Self | undefined = own && !records?.unpublished.includes(own) ? own.status : records?.self
  if (me === undefined || me.role === 'none') return { me: { role: 'none', groups: [] }, center: null, others: [] }

  const isListed = ({ status }: Seen) =>
    !records?.hidden.has(status.id) && !records?.hidden.has(status.appId)
  const around = all.filter(one => one !== own && isListed(one) && inGroup(me, one.status))
  if (own && isListed(own)) around.push(own)
  const masters = around.filter(one => one !== own && isAbove(me, one, all, records)).sort(newestFirst)
  const middle = me.role === 'master' ? own : masters[0]

  // This session and the masters above it stay however long they are quiet.
  const isKept = (one: Seen) => one === own || masters.includes(one)
  const others = around
    .filter(one => one !== middle && (isKept(one) || now - one.activeAt <= QUIET_MS))
    .sort((a, b) => Number(isKept(b)) - Number(isKept(a)) || newestFirst(a, b))
    .slice(0, max)
    // An order of their own: who was active last changes with every sign of life.
    .sort((a, b) => (keyOf(a.status) < keyOf(b.status) ? -1 : 1))
  const shown = ({ status }: Seen): LiveStatus => ({
    ...settle(status, now),
    title: titleOf(status, records),
  })

  return {
    me: { role: me.role, groups: me.groups },
    ownId: own && around.includes(own) ? own.status.id : undefined,
    center: middle && around.includes(middle) ? shown(middle) : null,
    others: others.map(shown),
  }
}

// ---------- dots ----------

/** Sets off a dot for each message not seen before, and answers whether there was one. */
function addDots(reader: Reader, members: LiveStatus[], now: number): boolean {
  reader.dots = reader.dots.filter(dot => now - dot.at < DOT_MS)
  for (const [key, at] of reader.sent) if (now - at > MESSAGE_FRESH_MS) reader.sent.delete(key)
  for (const [key, at] of reader.unmet) if (now - at > STARTING_MS) reader.unmet.delete(key)
  let isAny = false
  for (const from of members) {
    for (const { id, direction, peer, at } of from.messages) {
      if (direction !== 'sent' || peer === '') continue
      // The app id can come late, and a /clear changes the other.
      const keys = [from.id, from.appId].filter(Boolean).map(one => `${one}/${id}`)
      if (now - at > MESSAGE_FRESH_MS && !keys.some(key => reader.unmet.has(key))) continue
      const isSeen = keys.some(key => reader.sent.has(key))
      const to = members.find(one => keyOf(one) === peer)
      if (!isSeen && to === undefined) for (const key of keys) reader.unmet.set(key, at)
      if (!isSeen && (to === undefined || to === from)) continue
      for (const key of keys) {
        reader.sent.set(key, at)
        reader.unmet.delete(key)
      }
      if (isSeen || to === undefined) continue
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

/**
 * What a pane would draw differently: not the times, nor messages sent, which show as dots.
 * An agent's files and memory change all the time and show in its details alone: `opened` names whose are open.
 */
const drawnPart = ({ me, center, others, crew }: Omit<Group, 'dots'>, opened: string | null) => {
  const part = (status: LiveStatus) => ({
    ...status,
    at: 0,
    messages: status.messages.filter(one => one.direction === 'received'),
    ...(isAgent(status) && {
      files: keyOf(status) === opened ? status.files.map(one => ({ ...one, at: 0 })) : [],
      context: keyOf(status) === opened ? status.context : null,
    }),
  })

  return JSON.stringify([me, center && part(center), others.map(part), crew])
}

/** The group now, from what the reader knows. */
function groupNow(
  reader: Reader,
  ownId: string,
  now: number,
  crew: Crew | null,
): { group: Group; hasNewDot: boolean } {
  const named = crew && { ...crew, own: { ...crew.own, title: titleOf(crew.own, reader.records) } }
  const people = withCrew(groupOf(reader, ownId, now, crew ? Infinity : MAX_OTHERS), named)
  const hasNewDot = addDots(reader, people.center ? [people.center, ...people.others] : people.others, now)

  return { group: { ...people, dots: reader.dots }, hasNewDot }
}

/** One full read, for /subs and a pane's first draw. `useFiles` is off when nobody writes files. */
export async function readGroup(
  $: EngineInterface,
  now: number,
  { useFiles }: { useFiles: boolean },
): Promise<Group> {
  const reader = newReader()
  if (useFiles) {
    reader.paneOnAt = (await readSettings($)).paneOnAt ?? 0
    await readFiles($, reader.files)
  }
  reader.records = await readRecords($, now, publishedIn(reader))
  await modeNow($, true)

  return groupNow(reader, await $.session.id(), now, await crewNow($, now)).group
}

/**
 * Follows the group while the pane is shown, and tells of each change that
 * would be drawn, of the group or of the motion setting. `openedNow` names the
 * session whose details are open.
 */
export function watchGroup(
  $: EngineInterface,
  onChange: (group: Group, settings: Settings) => void,
  whenClosed?: () => void,
  whenOpen?: (isShown: boolean) => void | Promise<void>,
  openedNow: () => Promise<string | null> = async () => null,
): { stop: () => void } {
  const reader = newReader()
  let drawn = ''
  let isStopped = false
  const look = async () => {
    const settings = await readSettings($)
    if (!settings.pane) return
    const { paneOnAt = 0 } = settings
    // The files that no longer count leave their sessions to the transcripts.
    const isTurnedOn = paneOnAt !== reader.paneOnAt
    reader.paneOnAt = paneOnAt
    await readFiles($, reader.files)
    const startedAt = await $.clock.now()
    if (isTurnedOn || reader.records === null || startedAt - reader.records.readAt >= RECORDS_MS) {
      const last = reader.records
      reader.records = await readRecords($, startedAt, publishedIn(reader)).catch(
        () => last && { ...last, readAt: startedAt },
      )
    }
    const ownId = await $.session.id()
    const crew = await crewNow($, startedAt)
    // Read again: a dot sets off when it is seen, not when a slow read began.
    const { group, hasNewDot } = groupNow(reader, ownId, await $.clock.now(), crew)
    const part = `${settings.motion}${drawnPart(group, await openedNow())}`
    if (isStopped || (part === drawn && !hasNewDot)) return
    drawn = part
    onChange(group, settings)
  }
  const watcher = whileShown($, look, whenClosed, whenOpen)

  return {
    stop: () => {
      isStopped = true
      watcher.stop()
    },
  }
}
