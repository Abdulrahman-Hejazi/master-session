// Finding the sessions of a master-session group on disk, and what each is
// doing. No drawing here: the pane's module calls readSessions each refresh.
import type { EngineInterface } from 'claude-code'

import type { Me, Role, WorkView } from '../types'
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
  shortPath,
  startedTitles,
  type Parsed,
} from './parse'

/** A group's session stays listed while its transcript changed this recently. */
const GROUP_WINDOW_MS = 24 * 60 * 60_000
/** Outside any group, other sessions are listed while this recent. */
const LOOSE_WINDOW_MS = 30 * 60_000
/** A session is "working" while its transcript changed this recently. */
const ACTIVE_MS = 90_000
const MAX_SESSIONS = 12
const HEAD_BYTES = 200_000
const TAIL_BYTES = 3_500_000
const SCAN_STEP = 4_000_000
const MAX_SCANNED = 10

// Caches by transcript path. A reload empties them, which costs one re-read.
/** The group a transcript's first prompt names: fixed once written. */
const heads = new Map<string, string | null>()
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

/** Claude Code session ids behind each archived desktop-app session (`local_…`), read once. */
const archivedCli = new Map<string, string[]>()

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
 * The Claude Code session ids of sessions archived in the desktop app. The app
 * lists archived sessions by their `local_…` id in `archived-sessions.idx`;
 * each one's record names the Claude Code session (transcript) behind it.
 */
export async function archivedSessions($: EngineInterface): Promise<Set<string>> {
  const archived = new Set<string>()
  for (const dir of await sessionRecordDirs($)) {
    for (const id of archivedIn(await $.fs.read(`${dir}/archived-sessions.idx`).catch(() => ''))) {
      let cli = archivedCli.get(id)
      if (cli === undefined) {
        cli = cliIdsOf(await $.fs.read(`${dir}/${id}.json`).catch(() => ''))
        archivedCli.set(id, cli)
      }
      for (const one of cli) archived.add(one)
    }
  }

  return archived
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

/** The Claude Code session ids a desktop-app session record names. */
export function cliIdsOf(record: string): string[] {
  try {
    const parsed = JSON.parse(record) as Record<string, unknown>
    return [parsed.cliSessionId, parsed.lastAssistantCliSessionId].filter(
      (value, i, all): value is string => typeof value === 'string' && all.indexOf(value) === i,
    )
  } catch {
    return []
  }
}

function ago(ms: number): string {
  const min = Math.floor(ms / 60_000)

  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h`
}

async function listTranscripts($: EngineInterface, root: string, now: number) {
  const found: Transcript[] = []
  for (const project of await $.fs.list(root).catch(() => [])) {
    if (project.kind !== 'dir') continue
    const dir = `${root}/${project.name}`
    for (const file of await $.fs.list(dir).catch(() => [])) {
      if (file.kind !== 'file' || !file.name.endsWith('.jsonl')) continue
      if (now - file.mtimeMs > GROUP_WINDOW_MS) continue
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

async function headGroup($: EngineInterface, file: Transcript): Promise<string | null> {
  if (heads.has(file.path)) return heads.get(file.path) ?? null
  const text = await $.fs
    .read(file.path, { offset: 0, length: Math.min(file.size, HEAD_BYTES) })
    .catch(() => '')
  const group = groupOfHead(text)
  // A young transcript may not hold its brief yet: decide once it has.
  if (group !== null || file.size >= HEAD_BYTES) heads.set(file.path, group)

  return group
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

async function sessionView(
  $: EngineInterface,
  file: Transcript,
  role: Role,
  now: number,
): Promise<WorkView> {
  const parsed = await tailOf($, file)
  const cwd = parsed.cwd ?? ''
  const progress = progressOf(parsed.plan, parsed.isTurnEnded)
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
    folders: foldersOf(parsed.files, cwd),
    files: parsed.files.map(one => ({ ...one, path: shortPath(one.path, cwd) })),
  }
}

/** Works out this session's role and group, then the sessions to show. */
export async function readSessions($: EngineInterface, now: number) {
  const ownId = await $.session.id()
  const dir = await configDir($)
  const registry = mastersIn(await $.fs.read(`${dir}/master-sessions.txt`).catch(() => ''))
  const all = await listTranscripts($, `${dir}/projects`, now)
  const own = all.find(file => file.id === ownId)
  const others = all.filter(file => file.id !== ownId)

  // Who am I?
  const ownGroup = own ? await headGroup($, own) : null
  // Its own transcript first and fastest: the role decides what the pane shows.
  const ownScan = own ? await scan($, own, 8) : undefined
  const isMaster = registry.has(ownId) || ownScan?.startsSessions === true
  const role: Role = isMaster ? 'master' : ownGroup ? 'sub' : 'none'
  const groups = new Set<string>(ownGroup ? [ownGroup] : [])
  if (isMaster) for (const group of ownScan?.groups ?? []) groups.add(group)

  // Who is in my group? Sub-sessions are known by their brief's group; a
  // master names the sessions it started by title, and once one of a group
  // matches, the group brings in the rest (a renamed one included).
  const members: { file: Transcript; role: Role }[] = []
  const subs: { file: Transcript; group: string; title: string }[] = []
  const notSubs: Transcript[] = []
  for (const file of others) {
    const group = await headGroup($, file)
    if (group === null) notSubs.push(file)
    else subs.push({ file, group, title: (await tailOf($, file)).title ?? '' })
  }
  if (isMaster) {
    for (const sub of subs) if (ownScan?.titles.has(sub.title)) groups.add(sub.group)
  }
  for (const sub of subs) if (groups.has(sub.group)) members.push({ file: sub.file, role: 'sub' })
  if (role === 'sub' && own) {
    // The master of my group: a session that started sessions (or is
    // registered) and that names my group's folder or one of us by title.
    const ours = new Set(members.map(m => subs.find(s => s.file === m.file)?.title ?? ''))
    ours.add((await tailOf($, own)).title ?? '')
    ours.delete('')
    for (const file of notSubs.slice(0, MAX_SCANNED)) {
      const seen = await scan($, file)
      const isOurs = [...groups].some(g => seen.groups.has(g)) || [...seen.titles].some(t => ours.has(t))
      if ((registry.has(file.id) || seen.startsSessions) && isOurs) {
        members.push({ file, role: 'master' })
      }
    }
  }
  if (role === 'none') {
    for (const file of others) {
      if (now - file.mtime > LOOSE_WINDOW_MS) break
      const group = await headGroup($, file)
      members.push({ file, role: registry.has(file.id) ? 'master' : group ? 'sub' : 'none' })
    }
  }

  // Archived sessions still link a group together above, but aren't listed.
  const archived = await archivedSessions($).catch(() => new Set<string>())
  const shown = members.filter(member => !archived.has(member.file.id))
  members.length = 0
  members.push(...shown)
  const rank = (r: Role) => (r === 'master' ? 0 : 1)
  members.sort((a, b) => rank(a.role) - rank(b.role) || b.file.mtime - a.file.mtime)
  const views: WorkView[] = []
  for (const member of members.slice(0, MAX_SESSIONS)) {
    views.push(await sessionView($, member.file, member.role, now))
  }

  const live = new Set(all.map(file => file.path))
  for (const cache of [heads, tails, scans]) {
    for (const path of cache.keys()) if (!live.has(path)) cache.delete(path)
  }

  return { views, me: { role, groups: [...groups] } satisfies Me }
}
