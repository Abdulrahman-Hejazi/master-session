// This session's status file: what other sessions' panes know of it.
//
// It runs inside every session, so an event never waits for it: each hook
// passes its event on first and only then notes what changed. One write a
// second at most puts the latest state on disk, and only in a session that is
// in a group. A message's text is looked at for its sender and never kept.
import type { EngineInterface, Register, SessionState, TurnCompleteReason } from 'claude-code'

import type { LiveMessage, LiveStatus, Me, PlanStep, Touch } from '../types'
import { deriveState, holdsFor, isAppId, parseStatus } from './live'
import {
  HEAD_PROMPTS,
  addFinished,
  addTouch,
  applyPlan,
  baseName,
  isPlanTool,
  retired,
  shortPath,
  stepsOf,
  touchOf,
} from './parse'
import { findMe, liveDir, ownTranscript, readAgents } from './sessions'
import { readSettings } from './settings'

const WRITE_GAP_MS = 1_000
/** A session that works, or waits for an OK or an answer, writes this often without any change: readers know it is alive. */
const REFRESH_MS = 60_000
/** A write that failed is tried again after this long, then after twice as long each time, up to the longest. */
const RETRY_MS = 2_000
const RETRY_MAX_MS = 60_000
/** How often a sub-session looks for a master it has not found yet. */
const MASTER_RETRY_MS = 30_000
/** A message leaves the record this long after it was sent or taken in. */
const MESSAGE_KEEP_MS = 5 * 60_000
/** A status file nobody touched for this long is deleted. */
const FILE_KEEP_MS = 24 * 60 * 60_000

const SEND_TOOL = 'mcp__ccd_session_mgmt__send_message'
const START_TOOL = 'mcp__ccd_session__start_session'
/** The app id in that tool's answer. */
const STARTED = /\(session_id: (local_[0-9a-f-]{36})\b/

type SessionStartSource = 'startup' | 'resume' | 'clear' | 'compact' | 'fork'

type Conversation = {
  id: string
  plan: PlanStep[]
  /** A turn was answered since the task list last changed: the app checked its running step off. */
  isPlanSettled: boolean
  finished: string[]
  files: Touch[]
  context: LiveStatus['context']
  endReason: TurnCompleteReason | undefined
  tookMs: number | null
  /** Prompts seen since this module loaded. */
  prompts: number
}
const newConversation = (id: string): Conversation => ({
  id,
  plan: [],
  isPlanSettled: false,
  finished: [],
  files: [],
  context: null,
  endReason: undefined,
  tookMs: null,
  prompts: 0,
})

let talk = newConversation('')
type Self = Awaited<ReturnType<typeof findMe>>
const nobody: Self = {
  role: 'none',
  groups: [],
  startedTitles: [],
  title: '',
  appId: '',
  hasMaster: false,
}
let me = nobody
/** What the session was, while a turn runs in a conversation that no event has announced yet. */
let left: { talk: Conversation; me: Self } | null = null
/** Null until the engine says. */
let doing: SessionState | null = null
let messages: LiveMessage[] = []
let messageCount = 0
let turnStartedAt = 0
/** Messages the turn took in, and when it took the first. */
let turnTook: { count: number; at: number | null } = { count: 0, at: null }

// ---------- noting what happened, after the event it came from ----------

let notes: Promise<void> = Promise.resolve()

/** Notes run one at a time and in the order of their events. An error loses the note, never the event. */
function note($: EngineInterface, work: (now: number) => void | Promise<void>) {
  const at = $.clock.now()
  at.catch(() => undefined)
  notes = notes.then(async () => work(await at)).catch(() => undefined)
}

/**
 * Turns to the conversation the session runs now; true when what it is changed.
 * Only a /clear goes on as the same session: after a resume or a fork, the
 * check alone says who it is. A turn can begin before `source` is known.
 */
async function followConversation($: EngineInterface, source?: SessionStartSource): Promise<boolean> {
  const id = await $.session.id()
  let before = left
  if (id !== talk.id) {
    if (talk.id !== '') before = { talk, me }
    if (source !== 'clear') leave($)
    talk = newConversation(id)
    const said = await ownTranscript($).catch(() => null)
    if (said) {
      talk.plan = said.plan
      talk.isPlanSettled = said.isTurnEnded
      talk.finished = said.finished
      talk.files = said.files
      talk.endReason = said.isTurnEnded ? 'answer' : undefined
    }
  } else if (left === null || source === undefined) return false
  left = source === undefined ? before : null
  if (source === 'clear' && before !== null) goOnAs(before)

  return true
}

/** After a /clear: the same session, which finished what it finished before. */
function goOnAs(before: { talk: Conversation; me: Self }) {
  if (me.appId === '') me = before.me
  if (before.me.appId === '') return
  const { finished, plan, isPlanSettled } = before.talk
  talk.finished = addFinished(addFinished(finished, retired(plan, [], isPlanSettled)), talk.finished)
}

const isQueued = (one: LiveMessage) => one.direction === 'received' && one.takenAt === undefined

/** Marks the oldest messages of the queue as taken in. */
function takeIn(count: number, now: number) {
  let left = count
  messages = messages.map(one => {
    if (left === 0 || !isQueued(one)) return one
    left -= 1
    turnTook = { count: turnTook.count + 1, at: turnTook.at ?? now }
    return { ...one, takenAt: now }
  })
}

/** The messages still worth showing: a queued one however old it is. */
const recent = (now: number) =>
  messages.filter(one => isQueued(one) || now - (one.takenAt ?? one.at) <= MESSAGE_KEEP_MS)

function addMessage(direction: LiveMessage['direction'], peer: string, at: number): string {
  messageCount += 1
  const id = `${direction}-${at}-${messageCount}`
  messages = [...recent(at), { id, direction, peer, at }]

  return id
}

/** A session's app id as a message names it; any other address is not one. */
const peerOf = (address: unknown) => (isAppId(address) ? address : '')

/**
 * How many other sessions' messages a text holds: a row can carry several, each
 * in its envelope. `isPeer` says the engine calls it a peer's, envelope or not.
 * A subagent's report to its own session comes as a peer's too, and is none.
 */
function messagesIn(text: string, isPeer: boolean): number {
  const envelopes = text.match(/^\s*<cross-session-message\s/gm)?.length ?? 0
  if (envelopes > 0) return envelopes

  return isPeer && !/^\s*<agent-message\s/m.test(text) ? 1 : 0
}

/** The task list after one call of a tool that sets it. */
function notePlan(tool: string, args: Record<string, unknown>) {
  const plan = applyPlan(talk.plan, tool, args)
  talk.finished = addFinished(talk.finished, retired(talk.plan, plan, talk.isPlanSettled))
  talk.plan = plan
  talk.isPlanSettled = false
}

// ---------- who this session is ----------

let checks: Promise<void> = Promise.resolve()
/** When an answer that may have come too early is asked for again. */
let recheckAt: 'call' | 'turn-end' | null = null
let masterRetry: { cancel: () => void } | undefined
/** Counts the role checks as they begin: what an earlier one, or a list read begun before, found is old. */
let begun = 0
/** Told who this session is after each check, changed or not, and which check that was. */
let onChecked: (me: Me, check: number) => void = () => undefined

export const checksBegun = () => begun
export const ownAppId = () => me.appId

/**
 * Finds this session's role. A first prompt, and the app's record of a new
 * conversation, can reach the disk a moment after the turn began: so unless
 * the answer `isSure`, "in no group" is asked again before it is believed.
 */
function checkRole($: EngineInterface, isSure = false) {
  recheckAt = null
  begun += 1
  const check = begun
  checks = checks
    .then(() => findRole($, isSure, check))
    .catch(() => {
      recheckAt = 'turn-end'
    })
}

async function findRole($: EngineInterface, isSure: boolean, check: number) {
  const asked = talk
  masterRetry?.cancel()
  masterRetry = undefined
  try {
    const found = await findMe($, await $.clock.now())
    // Another conversation began meanwhile, and with it another check.
    if (asked !== talk) return
    settleRole($, found, isSure)
    onChecked({ role: me.role, groups: me.groups }, check)
  } finally {
    if (me.role === 'sub' && !me.hasMaster) retryMasterLater($)
  }
}

function settleRole($: EngineInterface, found: Self, isSure: boolean) {
  // The app does not list this conversation yet, though it knew the one before.
  const isEarly = found.appId === '' && me.appId !== ''
  if (!isSure && (found.role === 'none' || found.appId === '')) recheckAt = 'call'
  else if (isEarly || (found.appId === '' && left !== null)) recheckAt = 'turn-end'
  if (found.role === 'none' && me.role !== 'none') {
    if (isEarly || !isSure) return
    leave($)
  }
  me = {
    ...found,
    appId: found.appId || me.appId,
    title: found.title || me.title,
    // Until the app lists a new conversation, its first prompt says less than what is known already.
    startedIn: isEarly || found.startedIn === undefined ? me.startedIn : found.startedIn,
  }
  changed($)
}

function retryMasterLater($: EngineInterface) {
  masterRetry = $.clock.after(MASTER_RETRY_MS, () => void retryMaster($).catch(() => undefined))
}

/** Looks again, or while the pane is off, or that cannot be read, asks again later. */
async function retryMaster($: EngineInterface) {
  const isOn = await readSettings($).then(
    ({ pane }) => pane,
    () => false,
  )
  if (isOn) checkRole($)
  else retryMasterLater($)
}

/** For a change of the registry, which is written before this is called. */
export function roleChanged($: EngineInterface): void {
  checkRole($, true)
}

// ---------- the file ----------

export const liveFileName = (status: { appId: string; id: string }) => `${status.appId || status.id}.json`

let writes: Promise<void> = Promise.resolve()
let isWriteDue = false
let lastWriteAt = -Infinity
/** What is on disk: its path, its text but for the time, and that time. */
let written = { path: '', text: '', at: 0 }
let isRefreshDue = false
let refresh: { cancel: () => void } | undefined
let failures = 0
let retry: { cancel: () => void } | undefined

/** Asks for a write: at once, or a second after the last one. */
function changed($: EngineInterface) {
  if (me.role === 'none' || isWriteDue) return
  isWriteDue = true
  const run = () => {
    isWriteDue = false
    writes = writes.then(() => tryWrite($)).catch(() => undefined)
  }
  $.clock
    .now()
    .then(now => {
      const wait = Math.min(WRITE_GAP_MS, Math.max(0, lastWriteAt + WRITE_GAP_MS - now))
      lastWriteAt = now + wait
      if (wait === 0) run()
      else $.clock.after(wait, run)
    })
    .catch(() => {
      isWriteDue = false
    })
}

function keepFresh($: EngineInterface) {
  refresh?.cancel()
  refresh = $.clock.after(REFRESH_MS, () => {
    refresh = undefined
    isRefreshDue = true
    changed($)
  })
}

/** Once the pane is on again: no event may come to write on, as in a session that rests. */
export function publishAgain($: EngineInterface): void {
  changed($)
}

async function statusNow($: EngineInterface, now: number): Promise<LiveStatus> {
  const cwd = await $.session.cwd()
  const agents = await readAgents($, now)
  messages = recent(now)

  return {
    v: 1,
    id: talk.id,
    appId: me.appId,
    role: me.role,
    groups: me.groups,
    startedIn: me.startedIn,
    startedTitles: me.startedTitles,
    title: me.title || baseName(cwd) || talk.id.slice(0, 8),
    cwd,
    ...deriveState({ ...(doing ?? { status: 'idle' }), endReason: talk.endReason, steps: talk.plan }),
    steps: stepsOf(talk.plan, talk.isPlanSettled),
    finished: talk.finished,
    files: talk.files.map(one => ({ ...one, path: shortPath(one.path, cwd) })),
    agents: agents.map(({ id, title, status, done, total }) => ({ id, title, status, done, total })),
    messages,
    context: talk.context,
    tookMs: talk.tookMs,
    at: now,
  }
}

/** What this session would write, in a group or not. */
export async function ownStatus($: EngineInterface, now: number): Promise<LiveStatus> {
  const [id, status] = await Promise.all([$.session.id(), statusNow($, now)])

  // Right after a /clear no event has told of the new conversation yet.
  return { ...status, id }
}

/** Writes, and on failure asks again later: no event may come to do it, as in a session that waits for the person. */
async function tryWrite($: EngineInterface) {
  retry?.cancel()
  retry = undefined
  const isRefresh = isRefreshDue
  isRefreshDue = false
  try {
    await write($, isRefresh)
    failures = 0
  } catch {
    if (me.role === 'none') return
    isRefreshDue ||= isRefresh
    retry = $.clock.after(Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failures), () => {
      retry = undefined
      changed($)
    })
    failures += 1
  }
}

async function write($: EngineInterface, isRefresh: boolean) {
  if (me.role === 'none' || talk.id === '') return
  let status = await statusNow($, await $.clock.now())
  // Asked last, and of the store: a moment ago the pane may have been turned on elsewhere.
  const { pane, paneOnAt = 0 } = await readSettings($, true)
  // Readers pass over a file from before that.
  if (status.at < paneOnAt) status = await statusNow($, await $.clock.now())
  // It left its group while this was being read.
  if (status.role === 'none') return
  const isUnderway = holdsFor(status) !== null
  if (!isUnderway) {
    refresh?.cancel()
    refresh = undefined
  } else if (refresh === undefined) keepFresh($)
  if (!pane) return
  const path = `${await liveDir($)}/${liveFileName(status)}`
  const text = JSON.stringify({ ...status, at: 0 })
  const isCurrent = path === written.path && text === written.text && written.at >= paneOnAt
  if (!isRefresh && isCurrent) return
  const before = written.path
  // Until it lands, nothing is known to be on disk: the next try writes again.
  written = { path: before, text: '', at: 0 }
  if (isUnderway) keepFresh($)
  await $.fs.write(path, JSON.stringify(status))
  written = { path, text, at: status.at }
  // The app session's id was learned late, or the conversation changed: one file a session.
  if (before !== '' && before !== path) await $.fs.remove(before).catch(() => undefined)
}

/** The session leaves its group, if it is in one: its file goes, after any write under way. */
function leave($: EngineInterface) {
  if (me.role === 'none') {
    me = nobody
    return
  }
  const name = liveFileName({ appId: me.appId, id: talk.id })
  me = nobody
  refresh?.cancel()
  refresh = undefined
  retry?.cancel()
  retry = undefined
  isRefreshDue = false
  failures = 0
  writes = writes
    .then(async () => {
      // Before this load's first write, the file is the one an earlier load left.
      const path = written.path || `${await liveDir($)}/${name}`
      written = { path: '', text: '', at: 0 }
      await $.fs.remove(path)
    })
    .catch(() => undefined)
}

/** Deletes the files of sessions gone for a day: only ones this plugin wrote. */
async function sweep($: EngineInterface) {
  const dir = await liveDir($)
  const now = await $.clock.now()
  for (const entry of await $.fs.list(dir)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json') || now - entry.mtimeMs < FILE_KEEP_MS) continue
    const status = parseStatus(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))
    // Its session may have come back since the folder was listed.
    if (status === null || liveFileName(status) !== entry.name || now - status.at < FILE_KEEP_MS) continue
    await $.fs.remove(`${dir}/${entry.name}`).catch(() => undefined)
  }
}

// ---------- the events ----------

/**
 * At `session.start`, which a reload raises too. One module can hook it once, so register.tsx
 * calls this, and hears through `whenChecked` who the session turns out to be.
 */
export function startPublishing($: EngineInterface, whenChecked: typeof onChecked): void {
  onChecked = whenChecked
  note($, async () => {
    await followConversation($)
    // Only changes are raised: what the session is doing now is read once.
    const { state } = await $.session.info()
    doing ??= state ?? null
  })
  checks = checks
    .then(() => notes)
    .then(() => sweep($))
    .catch(() => undefined)
  checkRole($)
}

/** Looks at an event that was passed on already; what goes wrong in looking never reaches it. */
function passing<R>(passed: Promise<R>, look: () => void): Promise<R> {
  try {
    look()
  } catch {
    // A lost note is better than a disturbed session.
  }

  return passed
}

/** Looks at an event's result; a failed event has none. */
function onceDone<R>(passed: Promise<R>, look: (result: R) => void) {
  passed.then(look).catch(() => undefined)
}

export function hookPublisher(on: Parameters<Register>[0]): void {
  // After a /clear or a resume no session.start comes, but this does.
  on('classic.SessionStart', ($, e, next) =>
    passing(next(e), () => {
      const { source } = e
      note($, async () => {
        if (!(await followConversation($, source))) return
        checkRole($)
        changed($)
      })
    }),
  )

  on('session.state', ($, e, next) =>
    passing(next(e), () => {
      const { status, waitingFor } = e
      note($, () => {
        doing = { status, waitingFor }
        if (status === 'idle') {
          // At rest the queue is empty, so a message older than the last turn was taken in by it.
          messages = messages.map(one =>
            isQueued(one) && one.at < turnStartedAt ? { ...one, takenAt: turnStartedAt } : one,
          )
        }
        changed($)
      })
    }),
  )

  on('turn.start', ($, e, next) =>
    passing(next(e), () => {
      if (e.agentId !== undefined) return note($, () => changed($))
      const held = messagesIn(e.text, false)
      note($, async now => {
        await followConversation($)
        talk.endReason = undefined
        turnStartedAt = now
        // The row of its prompt was appended just before, and took them in already.
        takeIn(Math.max(0, held - turnTook.count), now)
        talk.prompts += 1
        // Outside a group, the next prompts can still name one.
        if (talk.prompts === 1 || (talk.prompts <= HEAD_PROMPTS && me.role === 'none')) checkRole($)
        changed($)
      })
    }),
  )

  on('turn.complete', ($, e, next) =>
    passing(next(e), () => {
      if (e.agentId !== undefined) return note($, () => changed($))
      const { reason } = e
      note($, now => {
        talk.endReason = reason
        if (reason === 'answer') talk.isPlanSettled = true
        // The app reports the end of its turn to the session that started this one.
        if (reason === 'answer' && me.startedIn) addMessage('sent', me.startedIn, now)
        talk.tookMs = turnTook.at === null ? null : now - turnTook.at
        turnTook = { count: 0, at: null }
        // A short turn can end before the check it began: that one says if another is due.
        void checks.then(() => {
          if (recheckAt !== null) checkRole($, true)
        })
        changed($)
      })
    }),
  )

  on('session.measure', ($, e, next) =>
    passing(next(e), () => {
      const { tokens, window, percent } = e.context
      note($, () => {
        talk.context = tokens === undefined || percent === undefined ? null : { tokens, window, percent }
        changed($)
      })
    }),
  )

  on('session.send', ($, e, next) => {
    const passed = next(e)

    return passing(passed, () => {
      const peer = peerOf(e.to)
      onceDone(passed, sent => {
        if (sent.isDelivered) noteSent($, peer)
      })
    })
  })

  on('session.receive', ($, e, next) => {
    const passed = next(e)

    return passing(passed, () => {
      if (e.agentId !== undefined || e.origin.kind !== 'peer' || messagesIn(e.text, true) === 0) return
      const peer = peerOf(/<cross-session-message\s(?:[^>]*\s)?from="([^"]*)"/.exec(e.text)?.[1])
      let id = ''
      // Noted at once, since the row that takes it in may follow closely.
      note($, now => {
        id = addMessage('received', peer, now)
        changed($)
      })
      onceDone(passed, got => {
        if (got.consumed === undefined) return
        // Another plugin took it: it never was in the queue.
        note($, () => {
          messages = messages.filter(one => one.id !== id)
          changed($)
        })
      })
    })
  })

  // A message is taken in as the row that starts a turn (`prompt`) or as one
  // handed to the turn under way (`delivery`).
  on('session.append', { door: ['prompt', 'delivery'] }, ($, e, next) =>
    passing(next(e), () => {
      if (e.agentId !== undefined) return
      const text = e.message.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
      const count = messagesIn(text, e.origin.kind === 'peer')
      if (count === 0) return
      note($, now => {
        takeIn(count, now)
        changed($)
      })
    }),
  )

  // The guard is the one hook this event may have without a matcher; this one hears every tool as well.
  on('tool.call', { tool: /./ }, ($, e, next) => {
    const passed = next(e)

    return passing(passed, () => {
      const tool: string = e.tool
      const args = e as unknown as Record<string, unknown>
      // Only these arguments are held on to: others can carry a message's text.
      const planArgs = isPlanTool(tool) ? args : null
      if (e.agentId !== undefined) {
        // register.tsx keeps a subagent's own task list; here it is only news.
        if (planArgs) note($, () => changed($))
      } else {
        const touch = touchOf(tool, args, 0)
        if (recheckAt === 'call') checkRole($, true)
        if (planArgs || touch) {
          note($, now => {
            if (planArgs) notePlan(tool, planArgs)
            if (touch) talk.files = addTouch(talk.files, { ...touch, at: now })
            changed($)
          })
        }
      }
      if (tool !== SEND_TOOL && tool !== START_TOOL) return
      const peer = peerOf(args.session_id)
      onceDone(passed, ran => {
        if (ran.deny !== undefined || ran.isError) return
        if (tool === SEND_TOOL) return noteSent($, peer)
        // The task it was given is the first message to it. A card yet to be pressed started none.
        const started = STARTED.exec(ran.text ?? '')?.[1]
        if (started !== undefined) noteSent($, started)
        checkRole($)
      })
    })
  })
}

function noteSent($: EngineInterface, peer: string) {
  note($, now => {
    addMessage('sent', peer, now)
    changed($)
  })
}
