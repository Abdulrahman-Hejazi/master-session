// The rules for a session's status record: its state, the words for it, and
// who is in a group. Pure, so the tests can hold them.
import type { LiveState, LiveStatus, PlanStep, Role, WaitReason, WorkView } from '../types'
import { stateOf } from './look'
import { stepsOf } from './parse'

/** Whether this is an app session's id: a message's address and a status file can hold anything. */
export const isAppId = (id: unknown): id is string => typeof id === 'string' && /^local_[\w-]+$/.test(id)

/** An agent's id in place of an app id, so that nothing offers to open it. */
export const AGENT_APP_ID = 'agent_'
export const isAgent = (status: LiveStatus) => status.appId.startsWith(AGENT_APP_ID)

/** A working session silent this long (no refresh of its file) shows as idle. */
export const STALE_MS = 180_000
/** One that waits for an OK or an answer keeps its state for longer: the person may be away. */
export const WAIT_STALE_MS = 10 * 60_000

/** What a waiting session asks for; anything not named here is an approval. */
const QUESTIONS = ['input needed', 'dialog open', 'goal proposal']

const stepsLeft = (steps: PlanStep[]) =>
  stepsOf(steps, true).filter(step => step.status !== 'completed').length

export function deriveState(now: {
  status: 'busy' | 'waiting' | 'idle'
  waitingFor?: string
  endReason?: 'answer' | 'aborted' | 'refusal' | 'error'
  steps: PlanStep[]
}): { state: LiveState; why: WaitReason | null } {
  if (now.status === 'busy') return { state: 'working', why: null }
  if (now.status === 'waiting') {
    return { state: 'waiting', why: QUESTIONS.includes(now.waitingFor ?? '') ? 'question' : 'approval' }
  }
  if (now.endReason === 'error' || now.endReason === 'refusal') {
    return { state: 'waiting', why: 'error' }
  }
  if (now.endReason === 'answer' && stepsLeft(now.steps) > 0) {
    return { state: 'waiting', why: 'steps' }
  }

  return { state: 'idle', why: null }
}

/**
 * How long a state holds without a sign of life, or null when its turn is over:
 * then the session gives none, and an error or steps left stay as they are.
 */
export function holdsFor({ state, why }: Pick<LiveStatus, 'state' | 'why'>): number | null {
  if (state === 'working') return STALE_MS

  return why === 'approval' || why === 'question' ? WAIT_STALE_MS : null
}

/** A session in the middle of a turn that went silent (it crashed, was closed, or the computer slept) is idle. */
export function settle(status: LiveStatus, now: number): LiveStatus {
  const limit = holdsFor(status)
  if (limit === null || now - status.at < limit) return status

  return { ...status, state: 'idle', why: null }
}

function took(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`
}

const received = (status: LiveStatus) => status.messages.filter(one => one.direction === 'received')

/** How many messages wait in its queue. */
export const queuedIn = (status: LiveStatus) => received(status).filter(one => one.takenAt === undefined).length

/** The words a node shows under its title: the first that applies. */
export function stateText(status: LiveStatus): string {
  if (status.why === 'approval') return 'Needs your OK'
  if (status.why === 'question') return 'Has a question'
  if (status.why === 'error') return 'Stopped on an error'
  if (status.why === 'steps') {
    const left = stepsLeft(status.steps)
    return `${left} ${left === 1 ? 'step' : 'steps'} left`
  }
  const queued = queuedIn(status)
  if (queued > 0) return `${queued} queued`
  if (status.state === 'working') return received(status).length > 0 ? 'Processing' : 'Working'

  return status.tookMs === null ? 'Idle' : `Took ${took(status.tookMs)}`
}

type Check = (value: unknown) => boolean

const isText: Check = value => typeof value === 'string'
const isNumber: Check = value => Number.isFinite(value)
const oneOf =
  (...allowed: unknown[]): Check =>
  value =>
    allowed.includes(value)
const listOf =
  (check: Check): Check =>
  value =>
    Array.isArray(value) && value.every(check)
const shaped =
  (fields: Record<string, Check>): Check =>
  value =>
    typeof value === 'object' &&
    value !== null &&
    Object.entries(fields).every(([key, check]) => check((value as Record<string, unknown>)[key]))
const orNull =
  (check: Check): Check =>
  value =>
    value === null || check(value)

const isStatus = shaped({
  v: oneOf(1),
  id: isText,
  appId: isText,
  role: oneOf('master', 'sub', 'none'),
  groups: listOf(isText),
  startedIn: value => value === undefined || value === null || isText(value),
  startedTitles: listOf(isText),
  title: isText,
  cwd: isText,
  state: oneOf('working', 'waiting', 'idle'),
  why: oneOf(null, 'approval', 'question', 'error', 'steps'),
  steps: listOf(shaped({ content: isText, status: oneOf('pending', 'in_progress', 'completed') })),
  finished: listOf(isText),
  files: listOf(shaped({ path: isText, action: isText, at: isNumber })),
  agents: listOf(shaped({ id: isText, title: isText, status: isText, done: isNumber, total: isNumber })),
  messages: listOf(
    shaped({
      id: isText,
      direction: oneOf('sent', 'received'),
      peer: isText,
      at: isNumber,
      takenAt: value => value === undefined || isNumber(value),
    }),
  ),
  context: orNull(shaped({ tokens: isNumber, window: isNumber, percent: isNumber })),
  tookMs: orNull(isNumber),
  at: isNumber,
})

/** A status file's record, or null when it is cut short, foreign or of another version. */
export function parseStatus(text: string): LiveStatus | null {
  try {
    const value: unknown = JSON.parse(text)

    return isStatus(value) ? (value as LiveStatus) : null
  } catch {
    return null
  }
}

/** Whether another session's record belongs to this session's group. */
export function inGroup(
  me: { role: Role; groups: string[]; startedTitles: string[]; title: string },
  other: LiveStatus,
): boolean {
  if (me.groups.some(group => other.groups.includes(group))) return true
  if (me.role === 'master') return me.startedTitles.includes(other.title)

  return me.role === 'sub' && other.role === 'master' && other.startedTitles.includes(me.title)
}

/** Whether `own` started the other: its brief says so, or where that is not known, a start_session call's title. */
export function isStartedBy(own: LiveStatus, other: LiveStatus): boolean {
  if (other.startedIn !== undefined) return own.appId !== '' && other.startedIn === own.appId

  return own.startedTitles.includes(other.title)
}

/**
 * The record of a session that publishes none, from what its transcript
 * shows. The group and the time are not in a view: `groups` is empty and
 * `at` is 0, for the caller to fill. `startedIn` is what its brief says.
 */
export function fromTranscript(view: WorkView, appId: string, startedIn?: string | null): LiveStatus {
  const seen = stateOf(view)

  return {
    v: 1,
    id: view.id,
    appId,
    role: view.role,
    groups: [],
    startedIn,
    startedTitles: [],
    title: view.title,
    cwd: view.cwd,
    ...deriveState({
      status: seen === 'working' ? 'busy' : 'idle',
      // Only a session whose turn ended reads as waiting or done.
      endReason: seen === 'waiting' || seen === 'done' ? 'answer' : undefined,
      steps: view.steps,
    }),
    steps: view.steps,
    finished: view.finished,
    files: view.files,
    agents: [],
    // The transcript only counts the queue: one unnamed message per place in it.
    messages: Array.from({ length: view.queued }, (_, at) => ({
      id: `queued-${view.id}-${at}`,
      direction: 'received' as const,
      peer: '',
      at: 0,
    })),
    context: null,
    tookMs: null,
    at: 0,
  }
}
