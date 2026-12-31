// Finding the sessions of a master-session group on disk, and what each is
// doing. No drawing here: the pane's module calls readSessions each refresh.
import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface } from 'claude-code'

import type { AgentWork, LiveStatus, Me, PlanStep, Role, WorkView } from '../types'
import {
  STARTS_SESSIONS,
  baseName,
  firstLine,
  foldersOf,
  groupOfHead,
  groupsIn,
  mastersIn,
  parseTranscript,
  progressOf,
  stepsOf,
  addFinished,
  MAX_FINISHED,
  shortPath,
  startedTitles,
  type Parsed,
} from './parse'

/** A group's session stays listed while its transcript changed this recently. */
const GROUP_WINDOW_MS = 24 * 60 * 60_000
/** While the app does not list a conversation, its records are asked for it again this often. */
const APP_RETRY_MS = 30_000
/** Outside any group, other sessions are listed while this recent. */
const LOOSE_WINDOW_MS = 30 * 60_000
/** A session is "working" while its transcript changed this recently. */
const ACTIVE_MS = 90_000
const MAX_SESSIONS = 12
const HEAD_BYTES = 200_000
const TAIL_BYTES = 3_500_000
const SCAN_STEP = 4_000_000
const MAX_SCANNED = 10
/** Earlier conversations of an app session (one per /clear) read for finished steps. */
const MAX_EARLIER = 3
/** A finished subagent stays listed this long. */
const AGENT_KEEP_MS = 15 * 60_000

/** What the tool.call hook has seen each subagent do, by its id. register.tsx, which
 *  writes it, declares the same one: Claude Code wants an atom declared in the file that uses it. */
const agentWork = atom({ plugin: 'master-session', key: 'agentWork' } as const, {}, {
  shape: 'work-1',
})

// Caches by transcript path. A reload empties them, which costs one re-read.
/**
 * The group a transcript's first prompts name, as a session's first conversation
 * and as any other: fixed once written. `size` is the file's when it was read.
 */
type Head = { size: number; asFirst: string | null; asOther: string | null }
const heads = new Map<string, Head>()
/** Parsed tails, kept while the file's size is unchanged. */
const tails = new Map<string, { size: number; parsed: Parsed }>()
/** Whole-file scans, read on a few megabytes a refresh until caught up. */
type Scan = { at: number; groups: Set<string>; titles: Set<string>; startsSessions: boolean }
const scans = new Map<string, Scan>()

type Transcript = { path: string; id: string; size: number; mtime: number }

export async function configDir($: EngineInterface): Promise<string> {
  const set = await $.env.get('CLAUDE_CONFIG_DIR')
  if (set) return set
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '~'

  return `${home}/.claude`
}

/** Where every session of a group keeps its status file. */
export async function liveDir($: EngineInterface): Promise<string> {
  return `${await configDir($)}/master-session-live`
}

/** What a desktop-app session record says about its conversations. */
export type AppRecord = {
  /** The conversation (Claude Code session id) it runs now. */
  current: string | null
  /** Every conversation it has had, the current one included: one per /clear. */
  all: string[]
  isArchived: boolean
  title?: string
}
/** Parsed records by path, kept while the file's size and time are unchanged. */
const records = new Map<string, { size: number; mtime: number; record: AppRecord }>()

/** One desktop-app session per conversation id: its current conversation and all of them. */
export type AppSessions = {
  /** Conversation id → the current conversation of the app session it belongs to. */
  currentOf: Map<string, string>
  /** Conversation id → every conversation of its app session. */
  siblingsOf: Map<string, string[]>
  /** Conversations of archived app sessions. */
  archived: Set<string>
  /** Deleted app sessions, by app id and by conversation id: the app marks each. */
  deleted: Set<string>
  /** Conversation id → its app session's own id (`local_…`) and title. */
  nameOf: Map<string, { appId: string; title: string }>
}
const noAppSessions = (): AppSessions => ({
  currentOf: new Map(),
  siblingsOf: new Map(),
  archived: new Set(),
  deleted: new Set(),
  nameOf: new Map(),
})
/** The last answer of appSessions, for the guard's registry check, and when it came. */
let lastApp = noAppSessions()
let lastAppAt = -Infinity

/**
 * Every conversation of the app session that `id` belongs to. The app writes a
 * new conversation (after a /clear) down a moment late, so one it does not list
 * is looked for again, now and then.
 */
export async function knownSiblings($: EngineInterface, id: string): Promise<string[]> {
  if (!lastApp.siblingsOf.has(id) && (await $.clock.now()) - lastAppAt >= APP_RETRY_MS) {
    await appSessions($).catch(() => undefined)
  }

  return lastApp.siblingsOf.get(id) ?? [id]
}

/** Folders holding the desktop app's Code session records: one per signed-in account. */
async function sessionRecordDirs($: EngineInterface): Promise<string[]> {
  const local = await $.env.get('LOCALAPPDATA')
  const home = await $.env.get('HOME')
  const roots: string[] = []
  if (local) roots.push(`${local}/Claude-Data`)
  if (home) roots.push(`${home}/Library/Application Support/Claude`)
  const dirs: string[] = []
  const subdirs = async (dir: string) =>
    (await $.fs.list(dir).catch(() => [])).filter(entry => entry.kind === 'dir').map(entry => `${dir}/${entry.name}`)
  for (const root of roots) {
    // <root>/[<profile>/]claude-code-sessions/<org>/<account>/
    for (const base of [root, ...(await subdirs(root))]) {
      for (const org of await subdirs(`${base}/claude-code-sessions`)) dirs.push(...(await subdirs(org)))
    }
  }

  return dirs
}

/**
 * The desktop app's sessions, read from its records. A `/clear` keeps the app
 * session (`local_…`) but starts a new conversation with a new id, so one app
 * session can own many transcripts; the record lists them all. Archived
 * sessions are flagged in the record and listed in `archived-sessions.idx`.
 * Of a deleted one the record is gone, and `deleted_<id>` files name its ids:
 * its own without the `local_`, and its conversation's.
 */
export async function appSessions($: EngineInterface): Promise<AppSessions> {
  const app = noAppSessions()
  for (const dir of await sessionRecordDirs($)) {
    const archivedIds = new Set(archivedIn(await $.fs.read(`${dir}/archived-sessions.idx`).catch(() => '')))
    for (const entry of await $.fs.list(dir).catch(() => [])) {
      const [, deletedId] = /^deleted_([\w-]+)$/.exec(entry.name) ?? []
      if (deletedId !== undefined) app.deleted.add(deletedId).add(`local_${deletedId}`)
      if (entry.kind !== 'file' || !/^local_[\w-]+\.json$/.test(entry.name)) continue
      const path = `${dir}/${entry.name}`
      let kept = records.get(path)
      if (kept === undefined || kept.size !== entry.size || kept.mtime !== entry.mtimeMs) {
        kept = { size: entry.size, mtime: entry.mtimeMs, record: recordOf(await $.fs.read(path).catch(() => '')) }
        records.set(path, kept)
      }
      const { record } = kept
      const current = record.current ?? record.all[record.all.length - 1]
      if (current === undefined) continue
      const appId = entry.name.slice(0, -'.json'.length)
      const isArchived = record.isArchived || archivedIds.has(appId)
      for (const id of record.all) {
        app.currentOf.set(id, current)
        app.siblingsOf.set(id, record.all)
        app.nameOf.set(id, { appId, title: record.title ?? '' })
        if (isArchived) app.archived.add(id)
      }
    }
  }
  // One the app lists is there, whatever mark is left of it.
  for (const [id, { appId }] of app.nameOf) for (const key of [id, appId]) app.deleted.delete(key)
  lastApp = app
  lastAppAt = await $.clock.now()

  return app
}

/** A desktop-app session record's conversations and archive flag; empty if unreadable. */
export function recordOf(text: string): AppRecord {
  const isId = (value: unknown): value is string => typeof value === 'string' && value !== ''
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const prior = Array.isArray(parsed.priorCliSessionIds) ? parsed.priorCliSessionIds.filter(isId) : []
    const current = isId(parsed.cliSessionId) ? parsed.cliSessionId : null
    const last = isId(parsed.lastAssistantCliSessionId) ? parsed.lastAssistantCliSessionId : null
    const all = [...prior, last, current].filter((id, i, list): id is string => isId(id) && list.indexOf(id) === i)

    const title = isId(parsed.title) ? parsed.title : undefined

    return { current, all, isArchived: parsed.isArchived === true, title }
  } catch {
    return { current: null, all: [], isArchived: false }
  }
}

/** The `local_…` ids an `archived-sessions.idx` lists; nothing if it can't be read. */
export function archivedIn(index: string): string[] {
  try {
    const ids = (JSON.parse(index || '{}') as { archived?: unknown }).archived
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && /^local_[\w-]+$/.test(id)) : []
  } catch {
    return []
  }
}

function ago(ms: number): string {
  const min = Math.floor(ms / 60_000)

  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h`
}

/** Every transcript on disk, newest first. */
async function listTranscripts($: EngineInterface, root: string) {
  const found: Transcript[] = []
  for (const project of await $.fs.list(root).catch(() => [])) {
    if (project.kind !== 'dir') continue
    const dir = `${root}/${project.name}`
    for (const file of await $.fs.list(dir).catch(() => [])) {
      if (file.kind !== 'file' || !file.name.endsWith('.jsonl')) continue
      found.push({
        path: `${dir}/${file.name}`,
        id: file.name.slice(0, -'.jsonl'.length),
        size: file.size,
        mtime: file.mtimeMs,
      })
    }
  }

  return found.sort((a, b) => b.mtime - a.mtime)
}

/** Null when the transcript's head names no group, undefined when it can't be read. */
async function headGroup($: EngineInterface, file: Transcript, as: 'asFirst' | 'asOther') {
  const kept = heads.get(file.path)
  // A young transcript may not hold its brief yet: read it again once it has grown.
  if (kept && (kept[as] !== null || kept.size >= HEAD_BYTES || kept.size === file.size)) return kept[as]
  const text = await $.fs
    .read(file.path, { offset: 0, length: Math.min(file.size, HEAD_BYTES) })
    .catch(() => undefined)
  if (text === undefined) return undefined
  const head: Head = { size: file.size, asFirst: groupOfHead(text), asOther: groupOfHead(text, false) }
  heads.set(file.path, head)

  return head[as]
}

/** Reads a few more steps of a transcript, and answers what it has found so far. */
async function scan($: EngineInterface, file: Transcript, steps = 2) {
  const seen: Scan = scans.get(file.path) ?? {
    at: 0,
    groups: new Set(),
    titles: new Set(),
    startsSessions: false,
  }
  for (let step = 0; step < steps && seen.at < file.size; step += 1) {
    // Step back a little so a mention cut by the last step is read whole.
    const offset = Math.max(0, seen.at - 2000)
    const length = Math.min(SCAN_STEP, file.size - offset)
    const text = await $.fs.read(file.path, { offset, length }).catch(() => '')
    for (const group of groupsIn(text)) seen.groups.add(group)
    for (const title of startedTitles(text)) seen.titles.add(title)
    seen.startsSessions ||= text.includes(STARTS_SESSIONS)
    seen.at = offset + length
    scans.set(file.path, seen)
  }

  return seen
}

async function tailOf($: EngineInterface, file: Transcript): Promise<Parsed> {
  const kept = tails.get(file.path)
  if (kept?.size === file.size) return kept.parsed
  const offset = Math.max(0, file.size - TAIL_BYTES)
  const text = await $.fs.read(file.path, { offset, length: file.size - offset }).catch(() => '')
  const parsed = parseTranscript(text)
  tails.set(file.path, { size: file.size, parsed })

  return parsed
}

/** What this session's own transcript says so far; null when it has none on disk yet. */
export async function ownTranscript($: EngineInterface): Promise<Parsed | null> {
  const { transcriptPath: path } = await $.session.info()
  const stat = path === '' ? undefined : await $.fs.stat(path).catch(() => undefined)

  return stat ? tailOf($, { path, id: '', size: stat.size, mtime: stat.mtimeMs }) : null
}

async function sessionView(
  $: EngineInterface,
  file: Transcript,
  role: Role,
  now: number,
  earlier: Transcript[] = [],
): Promise<WorkView> {
  const parsed = await tailOf($, file)
  const cwd = parsed.cwd ?? ''
  const progress = progressOf(parsed.plan, parsed.isTurnEnded)
  // What the app session finished before: earlier task lists here, then in the
  // conversations it had before each /clear, newest first.
  let finished = parsed.finished
  for (const one of earlier) {
    if (finished.length >= MAX_FINISHED) break
    const before = await tailOf($, one)
    const last = stepsOf(before.plan, true)
      .filter(step => step.status === 'completed' && step.content !== '')
      .map(step => step.content)
      .reverse()
    // Older than everything so far, so it goes behind.
    finished = addFinished(addFinished(before.finished, last), finished)
  }
  const quiet = now - file.mtime
  const isActive = !parsed.isTurnEnded && quiet < ACTIVE_MS
  const status = parsed.isTurnEnded
    ? `turn ended ${ago(quiet)} ago`
    : isActive
      ? 'working'
      : `quiet ${ago(quiet)}`

  return {
    id: file.id,
    kind: 'session',
    role,
    title: parsed.title ?? (baseName(cwd) || file.id.slice(0, 8)),
    cwd,
    status,
    isActive,
    ...progress,
    current: progress.current || firstLine(parsed.lastText ?? ''),
    steps: stepsOf(parsed.plan, parsed.isTurnEnded),
    finished,
    folders: foldersOf(parsed.files, cwd),
    files: parsed.files.map(one => ({ ...one, path: shortPath(one.path, cwd) })),
    queued: parsed.queued,
  }
}

/**
 * This session's role, from its own transcripts and the registry, and the
 * sessions around it. `isOwnKept` knows this session however long it was quiet.
 */
async function lookAround($: EngineInterface, now: number, isOwnKept = false) {
  const ownId = await $.session.id()
  const dir = await configDir($)
  const registry = mastersIn(await $.fs.read(`${dir}/master-sessions.txt`).catch(() => ''))
  const listed = await listTranscripts($, `${dir}/projects`)
  const all = listed.filter(file => now - file.mtime <= GROUP_WINDOW_MS)
  const app = await appSessions($).catch(() => lastApp)
  const byId = new Map(all.map(file => [file.id, file]))
  // One app session can own several conversations (one per /clear): its
  // transcripts, newest first, stand for it together.
  const siblings = (id: string) =>
    (app.siblingsOf.get(id) ?? [id])
      .map(one => byId.get(one))
      .filter((file): file is Transcript => file !== undefined)
      .sort((a, b) => b.mtime - a.mtime)
  const isRegistered = (id: string) => (app.siblingsOf.get(id) ?? [id]).some(one => registry.has(one))
  const listedById = new Map(listed.map(file => [file.id, file]))
  /**
   * The group the app session was started into: its brief opens its first
   * conversation, however old. Null when that one holds no brief, undefined
   * when it is gone, or not known to be the first.
   */
  const startedInOf = async (file: Transcript): Promise<string | null | undefined> => {
    const [firstId] = app.siblingsOf.get(file.id) ?? []
    if (firstId === undefined) return (await headGroup($, file, 'asOther')) ?? undefined
    const first = listedById.get(firstId)

    return first && headGroup($, first, 'asFirst')
  }
  /** The group the app session belongs to: with its first conversation gone, a brief in a later one may name it. */
  const groupOf = async (file: Transcript) => {
    const startedIn = await startedInOf(file)
    if (startedIn !== undefined) return startedIn
    for (const one of [file, ...siblings(file.id)]) {
      const group = await headGroup($, one, 'asOther')
      if (group) return group
    }
    return null
  }
  /** What all the app session's conversations mention, merged. */
  const scanAll = async (file: Transcript, steps?: number) => {
    const merged: Scan = { at: 0, groups: new Set(), titles: new Set(), startsSessions: false }
    for (const one of siblings(file.id).length > 0 ? siblings(file.id) : [file]) {
      const seen = await scan($, one, steps)
      for (const group of seen.groups) merged.groups.add(group)
      for (const title of seen.titles) merged.titles.add(title)
      merged.startsSessions ||= seen.startsSessions
    }
    return merged
  }
  const ownSiblings = new Set(app.siblingsOf.get(ownId) ?? [ownId])
  const own = byId.get(ownId) ?? (isOwnKept ? listed.find(file => file.id === ownId) : undefined)
  const others = all.filter(file => !ownSiblings.has(file.id))

  // Who am I?
  const ownGroup = own ? await groupOf(own) : null
  // Its own transcripts first and fastest: the role decides what the pane shows.
  const ownScan = own ? await scanAll(own, 8) : undefined
  const isMaster = isRegistered(ownId) || ownScan?.startsSessions === true
  const role: Role = isMaster ? 'master' : ownGroup ? 'sub' : 'none'
  const groups = new Set<string>(ownGroup ? [ownGroup] : [])
  if (isMaster) for (const group of ownScan?.groups ?? []) groups.add(group)

  return {
    ownId, own, ownGroup, ownScan, role, groups,
    listed, all, others, app, byId, siblings, isRegistered, startedInOf, groupOf, scanAll,
  }
}
type Around = Awaited<ReturnType<typeof lookAround>>

type Member = { file: Transcript; role: Role }

/**
 * Who is in my group? Sub-sessions are known by their brief's group; a
 * master names the sessions it started by title, and once one of a group
 * matches, the group brings in the rest (a renamed one included). Members
 * known already, whose transcripts are not among `others`, link groups too.
 */
async function groupMembers($: EngineInterface, around: Around, known: readonly LiveStatus[] = []) {
  const { own, ownScan, role, others, isRegistered, groupOf, scanAll } = around
  const groups = new Set(around.groups)
  const members: Member[] = []
  const subs: { file: Transcript; group: string; title: string }[] = []
  const notSubs: Transcript[] = []
  for (const file of others) {
    const group = await groupOf(file)
    if (group === null) notSubs.push(file)
    else subs.push({ file, group, title: (await tailOf($, file)).title ?? '' })
  }
  if (role === 'master') {
    for (const sub of subs) if (ownScan?.titles.has(sub.title)) groups.add(sub.group)
    for (const one of known) {
      if (one.role === 'sub' && ownScan?.titles.has(one.title)) for (const group of one.groups) groups.add(group)
    }
  }
  for (const sub of subs) if (groups.has(sub.group)) members.push({ file: sub.file, role: 'sub' })
  if (role === 'sub' && own) {
    // The master of my group: a session that started sessions (or is
    // registered) and that names my group's folder or one of us by title.
    const ours = new Set(members.map(m => subs.find(s => s.file === m.file)?.title ?? ''))
    for (const one of known) if (one.groups.some(group => groups.has(group))) ours.add(one.title)
    ours.add((await tailOf($, own)).title ?? '')
    ours.delete('')
    for (const file of notSubs.slice(0, MAX_SCANNED)) {
      const seen = await scanAll(file)
      const isOurs = [...groups].some(g => seen.groups.has(g)) || [...seen.titles].some(t => ours.has(t))
      if ((isRegistered(file.id) || seen.startsSessions) && isOurs) {
        members.push({ file, role: 'master' })
      }
    }
  }

  return { groups, members }
}

/** What a session is in its group: enough to tell who else is in it. */
export type Self = Me & { startedIn?: string | null; startedTitles: string[]; title: string; appId: string }

async function selfOf($: EngineInterface, around: Around, groups: Set<string>): Promise<Self> {
  const { role, ownId, own, ownScan, app, startedInOf } = around
  const { appId = '', title = '' } = app.nameOf.get(ownId) ?? {}
  if (role === 'none') return { role, groups: [], startedTitles: [], title, appId }
  // The app names a group after the session that starts it.
  if (role === 'master' && appId !== '') groups.add(appId)

  return {
    role,
    groups: [...groups],
    startedIn: own && (await startedInOf(own)),
    startedTitles: [...(ownScan?.titles ?? [])],
    title: title || (own && (await tailOf($, own)).title) || '',
    appId,
  }
}

/** This session's own part, without reading what the others are doing. */
export async function findMe($: EngineInterface, now: number): Promise<Self & { hasMaster: boolean }> {
  const around = await lookAround($, now)
  const { role } = around
  const { groups, members } =
    role === 'none' ? { groups: around.groups, members: [] } : await groupMembers($, around)

  return {
    ...(await selfOf($, around, groups)),
    hasMaster: role === 'master' || members.some(member => member.role === 'master'),
  }
}

/** What the members show, the master first, then the most recent. */
async function viewsOf($: EngineInterface, around: Around, members: Member[], now: number) {
  const { app, byId, siblings } = around
  // One row per app session, shown by its current conversation (or its newest
  // one on disk). Archived and deleted sessions still link a group above, but aren't listed.
  const rows = new Map<string, Member>()
  for (const member of members) {
    if (app.archived.has(member.file.id) || app.deleted.has(member.file.id)) continue
    const key = app.currentOf.get(member.file.id) ?? member.file.id
    const shown = byId.get(key) ?? siblings(member.file.id)[0] ?? member.file
    const kept = rows.get(key)
    if (kept === undefined || (kept.role !== 'master' && member.role === 'master')) {
      rows.set(key, { file: shown, role: member.role })
    }
  }
  const listed = [...rows.values()]
  const rank = (r: Role) => (r === 'master' ? 0 : 1)
  listed.sort((a, b) => rank(a.role) - rank(b.role) || b.file.mtime - a.file.mtime)
  const views: { view: WorkView; file: Transcript }[] = []
  for (const member of listed.slice(0, MAX_SESSIONS)) {
    const earlier = siblings(member.file.id)
      .filter(one => one.id !== member.file.id)
      .slice(0, MAX_EARLIER)
    views.push({ view: await sessionView($, member.file, member.role, now, earlier), file: member.file })
  }

  return views
}

/** Works out this session's role and group, then the sessions to show. */
export async function readSessions($: EngineInterface, now: number) {
  const around = await lookAround($, now)
  const { role, listed, all, others, isRegistered, groupOf } = around
  const { groups, members } = await groupMembers($, around)
  if (role === 'none') {
    for (const file of others) {
      if (now - file.mtime > LOOSE_WINDOW_MS) break
      const group = await groupOf(file)
      members.push({ file, role: isRegistered(file.id) ? 'master' : group ? 'sub' : 'none' })
    }
  }

  const views = (await viewsOf($, around, members, now)).map(one => one.view)

  const forget = (cache: Map<string, unknown>, files: Transcript[]) => {
    const live = new Set(files.map(file => file.path))
    for (const path of cache.keys()) if (!live.has(path)) cache.delete(path)
  }
  // A brief counts however old it is.
  forget(heads, listed)
  forget(tails, all)
  forget(scans, all)

  return { views, me: { role, groups: [...groups] } satisfies Me }
}

/**
 * A session of the group with no status file: what its transcript shows, the
 * group it was started into where that is known, and when it last changed.
 */
export type Unpublished = { view: WorkView; appId: string; startedIn?: string | null; activeAt: number }

/** The titles a session started others with, as far as its transcripts were read. */
export type Started = { appId: string; id: string; titles: string[] }

/**
 * This session, and those of its group that are not among `published`, the
 * ones known from their status files: no transcript of theirs is read.
 */
export async function readUnpublished(
  $: EngineInterface,
  now: number,
  published: readonly LiveStatus[],
): Promise<{ self: Self; app: AppSessions; sessions: Unpublished[]; started: Started[] }> {
  const around = await lookAround($, now, true)
  const { ownId, own, app, listed } = around
  const appIdOf = (id: string) => app.nameOf.get(id)?.appId ?? ''
  /** The status of the app session a conversation belongs to. */
  const statusOf = (id: string) => {
    const conversations = app.siblingsOf.get(id) ?? [id]
    return published.find(one => conversations.includes(one.id) || (one.appId !== '' && one.appId === appIdOf(id)))
  }
  const others = around.others.filter(file => statusOf(file.id) === undefined)
  // This session's own file can know more than its transcript: a /clear leaves the brief behind.
  const mine = statusOf(ownId)
  const role = mine?.role ?? around.role
  if (role === 'none') return { self: await selfOf($, around, new Set()), app, sessions: [], started: [] }
  const joined = { ...around, others, role, groups: new Set([...around.groups, ...(mine?.groups ?? [])]) }
  const { groups, members } = await groupMembers($, joined, published)
  // A group is named after the session that started it: this one's master, however long it was quiet.
  const starters = new Set(role === 'sub' ? groups : [])
  if (around.ownGroup !== null) starters.add(around.ownGroup)
  for (const file of listed) {
    if (starters.has(appIdOf(file.id)) && statusOf(file.id) === undefined) members.push({ file, role: 'master' })
  }
  const views = await viewsOf($, around, members, now)
  if (own && !mine) views.push(...(await viewsOf($, around, [{ file: own, role }], now)))
  const sessions: Unpublished[] = []
  for (const { view, file } of views) {
    sessions.push({ view, appId: appIdOf(file.id), startedIn: await around.startedInOf(file), activeAt: file.mtime })
  }
  // Archived sessions are among these too.
  const started = listed.flatMap(({ path, id }) => {
    const titles = [...(scans.get(path)?.titles ?? [])]
    return titles.length > 0 ? [{ appId: appIdOf(id), id, titles }] : []
  })

  return { self: await selfOf($, joined, groups), app, sessions, started }
}

function agentView(agent: AgentInfo, work: AgentWork | undefined): WorkView {
  const isFinished = ['completed', 'failed', 'killed'].includes(agent.status)
  const progress = progressOf(work?.plan ?? [], isFinished)
  const files = work?.files ?? []

  return {
    id: agent.id,
    kind: 'agent',
    role: 'none',
    title: agent.description || agent.name || agent.type,
    cwd: agent.cwd,
    status: agent.status,
    isActive: agent.status === 'running',
    ...progress,
    percent: progress.percent ?? (agent.status === 'completed' ? 1 : null),
    current: progress.current || firstLine(agent.label),
    steps: stepsOf(work?.plan ?? [], isFinished),
    finished: [],
    folders: foldersOf(files, agent.cwd),
    files: files.map(one => ({ ...one, path: shortPath(one.path, agent.cwd) })),
    queued: 0,
  }
}

/** What master agent's agents at work had done as the last conversation ended: the engine then empties the state. */
let carried: Record<string, AgentWork> = {}

export async function agentWorkNow($: EngineInterface): Promise<Record<string, AgentWork>> {
  return { ...carried, ...(await read($, agentWork)) }
}

/** What an agent has done so far, given what the state holds. */
export const workOf = (all: Record<string, AgentWork>, id: string): AgentWork => all[id] ?? carried[id] ?? { files: [], plan: [] }

/** Keeps the work of these agents through a /clear or a resume, and nobody else's. */
export async function carryAgentWork($: EngineInterface, ids: string[]): Promise<void> {
  const work = ids.length === 0 ? {} : await agentWorkNow($)
  carried = Object.fromEntries(Object.entries(work).filter(([id]) => ids.includes(id)))
}

/** Gives a subagent this task list, and answers the one it had. */
export async function swapPlan($: EngineInterface, id: string, plan: PlanStep[]): Promise<PlanStep[]> {
  const before = (await agentWorkNow($))[id]?.plan ?? []
  if (before.length > 0 || plan.length > 0) {
    await update($, agentWork, all => ({ ...all, [id]: { files: workOf(all, id).files, plan } }))
  }

  return before
}

/** This session's own subagents, newest first. */
export async function readAgents($: EngineInterface, now: number): Promise<WorkView[]> {
  const list = await $.agent.list().catch(() => [] as AgentInfo[])
  const work = await agentWorkNow($)

  return list
    .filter(agent => {
      const isOver = ['completed', 'failed', 'killed'].includes(agent.status)
      return !isOver || now - agent.startTime < AGENT_KEEP_MS
    })
    .sort((a, b) => b.startTime - a.startTime)
    .map(agent => agentView(agent, work[agent.id]))
}
