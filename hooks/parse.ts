// Pure helpers: reading a transcript's tail, replaying task lists, and
// turning paths into what the pane shows. No `$` here, so they test alone.
import type { PlanStep, StepStatus, Touch } from '../types'

const FILE_ACTIONS: Record<string, string> = {
  Read: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'write',
  NotebookEdit: 'edit',
  Grep: 'search',
  Glob: 'search',
}

const MAX_FILES = 6
/** Steps kept from earlier task lists. */
export const MAX_FINISHED = 15

type Args = Record<string, unknown>

export const isPlanTool = (tool: string) =>
  tool === 'TodoWrite' || tool.endsWith('__update_plan')

/** The file a tool call touches, if it touches one. */
export function touchOf(tool: string, args: Args, at: number): Touch | null {
  const action = FILE_ACTIONS[tool]
  if (action === undefined) return null
  const path = args.file_path ?? args.notebook_path ?? args.path
  if (typeof path !== 'string' || path === '') return null

  return { path, action, at }
}

const asStatus = (s: unknown): StepStatus =>
  s === 'completed' || s === 'in_progress' ? s : 'pending'

/**
 * The task list after one call of the desktop app's update_plan or of
 * TodoWrite. update_plan sends the whole list once, then only moves
 * ({ advance }, { done, start }), so the list is replayed call by call.
 */
export function applyPlan(plan: PlanStep[], tool: string, args: Args): PlanStep[] {
  if (!isPlanTool(tool)) return plan
  const list = Array.isArray(args.items) ? args.items : args.todos
  if (Array.isArray(list)) {
    return list
      .filter((one): one is Args => typeof one === 'object' && one !== null)
      .map(one => ({ content: String(one.content ?? ''), status: asStatus(one.status) }))
  }
  const next = plan.map(step => ({ ...step }))
  if (args.advance === true) {
    const running = next.find(step => step.status === 'in_progress')
    if (running) running.status = 'completed'
    const pending = next.find(step => step.status === 'pending')
    if (pending) pending.status = 'in_progress'
  }
  if (Array.isArray(args.done)) {
    for (const n of args.done) {
      const step = typeof n === 'number' ? next[n - 1] : undefined
      if (step) step.status = 'completed'
    }
  }
  const started = typeof args.start === 'number' ? next[args.start - 1] : undefined
  if (started) {
    for (const step of next) if (step.status === 'in_progress') step.status = 'pending'
    started.status = 'in_progress'
  }

  return next
}

/**
 * The task list as the person sees it: once a turn ended with nothing
 * pending, the app has checked off the last running step.
 */
export function stepsOf(plan: PlanStep[], isTurnEnded: boolean): PlanStep[] {
  const isAllButLast = isTurnEnded && !plan.some(step => step.status === 'pending')

  return plan.map(step =>
    isAllButLast && step.status === 'in_progress' ? { ...step, status: 'completed' } : step,
  )
}

/**
 * When a new task list replaces the old one, the old list's finished steps
 * that the new one doesn't carry on, newest first. TodoWrite resends the
 * same list with new marks, so steps it repeats are not counted twice.
 */
export function retired(old: PlanStep[], next: PlanStep[], isTurnEnded: boolean): string[] {
  const kept = new Set(next.map(step => step.content))

  return stepsOf(old, isTurnEnded)
    .filter(step => step.status === 'completed' && step.content !== '' && !kept.has(step.content))
    .map(step => step.content)
    .reverse()
}

/** Adds newest-first entries in front, without repeats, capped. */
export function addFinished(finished: string[], newer: string[]): string[] {
  const out: string[] = []
  for (const one of [...newer, ...finished]) if (!out.includes(one)) out.push(one)

  return out.slice(0, MAX_FINISHED)
}

/**
 * The queue's length after one of the transcript's queue-operation rows: a
 * message is queued (enqueue), taken as the next prompt (dequeue), taken in
 * mid-turn or deleted (remove), or all are taken at once (popAll). A tail
 * read can start between an enqueue and its dequeue, so it never goes below 0.
 */
export function queuedAfter(queued: number, operation: unknown): number {
  if (operation === 'enqueue') return queued + 1
  if (operation === 'popAll' || operation === 'clear') return 0
  if (operation === 'dequeue' || operation === 'remove') return Math.max(0, queued - 1)

  return queued
}

/** Keeps the latest touch per path, newest first. */
export function addTouch(files: Touch[], touch: Touch): Touch[] {
  return [touch, ...files.filter(one => one.path !== touch.path)].slice(0, MAX_FILES)
}

export type Parsed = {
  title?: string
  cwd?: string
  plan: PlanStep[]
  /** Steps finished in task lists this transcript replaced, newest first. */
  finished: string[]
  files: Touch[]
  lastText?: string
  /** Messages in the session's queue at the end of the transcript. */
  queued: number
  /** The last thing in the transcript is a reply that ended its turn. */
  isTurnEnded: boolean
}

type Block = { type?: string; name?: string; input?: Args; text?: string }

/**
 * Reads the JSON lines of a transcript (or its tail: a first line cut in
 * half is skipped as unreadable) into what the pane needs.
 */
export function parseTranscript(text: string): Parsed {
  const out: Parsed = { plan: [], finished: [], files: [], queued: 0, isTurnEnded: false }
  // Whether a turn ended since the task list last changed: the app checks the
  // running step off at that end, so a list replaced later had it done.
  let endedSincePlan = false
  for (const line of text.split('\n')) {
    if (line.length < 2 || line[0] !== '{') continue
    let row: Args
    try {
      row = JSON.parse(line) as Args
    } catch {
      continue
    }
    if (typeof row.customTitle === 'string') out.title = row.customTitle
    else if (typeof row.agentName === 'string') out.title = row.agentName
    if (typeof row.cwd === 'string') out.cwd = row.cwd
    if (row.isSidechain === true) continue
    if (row.type === 'queue-operation') {
      out.queued = queuedAfter(out.queued, row.operation)
      continue
    }
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : 0
    const message = row.message as { content?: unknown; stop_reason?: unknown } | undefined
    if (row.type === 'user') {
      out.isTurnEnded = false
      continue
    }
    if (row.type !== 'assistant' || !message) continue
    out.isTurnEnded = message.stop_reason === 'end_turn'
    if (out.isTurnEnded) endedSincePlan = true
    if (!Array.isArray(message.content)) continue
    for (const block of message.content as Block[]) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        out.lastText = block.text.trim()
      }
      if (block.type !== 'tool_use' || typeof block.name !== 'string') continue
      const args = block.input ?? {}
      const plan = applyPlan(out.plan, block.name, args)
      if (plan !== out.plan) {
        out.finished = addFinished(out.finished, retired(out.plan, plan, endedSincePlan))
        out.plan = plan
        endedSincePlan = false
      }
      const touch = touchOf(block.name, args, at)
      if (touch) out.files = addTouch(out.files, touch)
    }
  }

  return out
}

const slashes = (p: string) => p.replace(/\\/g, '/')

/** The path as shown: relative to the working folder when inside it. */
export function shortPath(path: string, cwd: string): string {
  const p = slashes(path)
  const base = slashes(cwd).replace(/\/$/, '')
  if (base && p.toLowerCase() === base.toLowerCase()) return ''
  if (base && p.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
    return p.slice(base.length + 1)
  }

  return p
}

export function folderOf(path: string): string {
  const p = slashes(path)
  const cut = p.lastIndexOf('/')

  return cut <= 0 ? '.' : p.slice(0, cut)
}

export function baseName(path: string): string {
  const p = slashes(path).replace(/\/$/, '')

  return p.slice(p.lastIndexOf('/') + 1)
}

/**
 * Steps done and total. The desktop app checks the last in-progress step
 * off when a turn ends normally, which the transcript does not record: so
 * once the turn ended with nothing pending, that step counts as done.
 */
export function progressOf(plan: PlanStep[], isTurnEnded: boolean) {
  const isAllButLast = isTurnEnded && !plan.some(step => step.status === 'pending')
  const done = plan.filter(
    step => step.status === 'completed' || (isAllButLast && step.status === 'in_progress'),
  ).length
  const running = plan.find(step => step.status === 'in_progress')?.content ?? ''

  return {
    done,
    total: plan.length,
    percent: plan.length > 0 ? done / plan.length : null,
    current: isTurnEnded ? '' : running,
  }
}

/** A path outside the working folder, cut to its last two parts. */
export function compact(path: string): string {
  const isAbsolute = /^[A-Za-z]:/.test(path) || path.startsWith('/')
  if (!isAbsolute) return path
  const parts = path.split('/').filter(Boolean)

  return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`
}

/** Folders of the touched files, relative to cwd, newest first. */
export function foldersOf(files: Touch[], cwd: string): string[] {
  const seen: string[] = []
  for (const file of files) {
    const folder = file.action === 'search' ? file.path : folderOf(file.path)
    const shown = compact(shortPath(folder, cwd)) || '.'
    if (!seen.includes(shown)) seen.push(shown)
  }

  return seen.slice(0, 4)
}

// The desktop app gives a group of sessions one shared notes folder,
// `.../side-session-notes/local_<id>`. That id is the group's id. In a
// transcript the backslashes of a Windows path come doubled by JSON.
const GROUP = /side-session-notes[\\/]+(local_[0-9a-f-]{36})/g
const SUB_BRIEF =
  /Shared notes folder for this group of sessions[^\n]*?side-session-notes[\\/]+(local_[0-9a-f-]{36})/
// A session that another session's message started: the sender's id, which is
// also the name of the notes folder of the group it starts.
const STARTED_BY = /^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message from="(local_[0-9a-f-]{36})"/
const IS_MESSAGE = /^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message\s/

/**
 * Only the first prompts can name a group: a session that later quotes a brief
 * (reading another session's transcript) is not a sub-session for it.
 */
export const HEAD_PROMPTS = 3

/**
 * The group a sub-session belongs to, read from its first messages: the
 * app starts each sub-session with a brief naming the group's notes folder.
 * Null for a session nobody started (a master, or any other session).
 *
 * Another session's message counts only as what started the session: nothing
 * comes before it, and the conversation is the session's first (`isFirst`).
 * Any other is a report or a question, whatever it quotes.
 */
export function groupOfHead(head: string, isFirst = true): string | null {
  let prompts = 0
  let isOpening = isFirst
  for (const line of head.split('\n')) {
    if (prompts >= HEAD_PROMPTS) break
    if (!line.startsWith('{')) continue
    let row: Args
    try {
      row = JSON.parse(line) as Args
    } catch {
      continue
    }
    if (row.type !== 'user' && row.type !== 'assistant') continue
    const mayBeMessage = isOpening
    isOpening = false
    const content = (row.message as { content?: unknown } | undefined)?.content
    if (row.type !== 'user' || typeof content !== 'string') continue
    prompts += 1
    if (IS_MESSAGE.test(content) && !mayBeMessage) continue
    const match = SUB_BRIEF.exec(content) ?? STARTED_BY.exec(content)
    if (match?.[1]) return match[1]
  }

  return null
}

/** Marks a transcript whose session started sub-sessions: a master. */
export const STARTS_SESSIONS = '"name":"mcp__ccd_session__start_session"'

const STARTED_TITLE =
  /"name":"mcp__ccd_session__start_session","input":\{[^}]*?"title":"((?:[^"\\]|\\.)*)"/g

/** The titles of the sessions a stretch of a master's transcript started. */
export function startedTitles(text: string): string[] {
  const titles: string[] = []
  for (const match of text.matchAll(STARTED_TITLE)) {
    try {
      titles.push(JSON.parse(`"${match[1] ?? ''}"`) as string)
    } catch {
      // A title cut by the read: the next read has it whole.
    }
  }

  return titles
}

/** Every group id a stretch of transcript mentions. */
export function groupsIn(text: string): string[] {
  return [...new Set([...text.matchAll(GROUP)].map(match => match[1] ?? ''))].filter(Boolean)
}

/** The session ids in the master-session guard's registry file. */
export function mastersIn(registry: string): Set<string> {
  return new Set(
    registry
      .split('\n')
      .map(line => line.split('\t')[0]?.trim() ?? '')
      .filter(id => /^[A-Za-z0-9_-]{8,128}$/.test(id)),
  )
}

export function firstLine(text: string, max = 120): string {
  const line = text.split('\n').find(one => one.trim() !== '')?.trim() ?? ''

  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
