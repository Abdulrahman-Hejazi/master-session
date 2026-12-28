// The master agent mode's agents, from the brief that starts each one to the
// handover file it ends with. What they may do meanwhile is in crew-guard.ts.
//
// Who is at work is kept in the state, which outlives a reload of the plugin.
// Every hook passes its event on when something in it fails.
import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentReportInput, AgentSpawnInput, EngineInterface, Register } from 'claude-code'

import type { AgentMode, AgentType, LiveMessage, Member } from '../types'
import { briefVerdict, takenReason } from './crew-brief'
import { TYPES, typeOf } from './crew-guard'
import { askMode, crewMode } from './crew-mode'
import { norm } from './guard'

export { briefVerdict, readBrief } from './crew-brief'

/** How often an agent is held for its handover file before it may end without. */
export const REMINDERS = 2
/** An agent whose memory is this full, in percent, gets no more work. */
export const FULL_PERCENT = 70
/** How long an agent that is gone still shows. */
export const GONE_MS = 60_000
/** Messages kept for each member. */
const MESSAGES = 10

const crew = atom({ plugin: 'master-session', key: 'crew' } as const, [], {
  shape: 'crew-1',
})

// ---------- what a refusal says ----------

const OTHER_AGENT = `Master agent: only its own types of agents start here: ${TYPES.map(type => `master-session:${type}`).join(', ')}.`
const INSIDE_AGENT = 'Master agent: agents start no agents of their own. The master starts them.'
const TEAMMATE = "Master agent: a teammate can't be followed to its handover file. Start this agent without a `name`."
const NOT_CHOSEN =
  "Master agent: the user hasn't chosen how agents work yet, so no agent starts. The box comes again with the next one."
const GONE = 'Master agent: this agent is gone. Start a new one and name the files it should read.'

const fullReason = (percent: number) =>
  `Master agent: this agent's memory is ${percent}% full, so it gets no more work. Start a new one and name the files it should read.`
const reminder = (report: string) =>
  `Write your handover file first: ${report}. It needs these parts: Asked, Done or found, Proof, Open questions, Next.`
const missingNote = (report: string) => `No handover file: ${report} is missing. Tell the user what is missing.`

// ---------- members ----------

/** An accepted brief whose agent is starting: its first events come before its start has answered. `id` is '' until known. */
type Start = { id: string; member: Omit<Member, 'id' | 'messages'> }

let starts: Start[] = []
const isWaiting = (start: Start) => start.id === ''
/** Handover files given to a brief in this session. */
const claimed = new Set<string>()
/** Agents that were looked up and aren't members: null for another type than ours. */
const strangers = new Map<string, AgentType | null>()

/** The mode's agents, in the order they started. */
export async function members($: EngineInterface): Promise<Member[]> {
  return read($, crew)
}

async function change($: EngineInterface, id: string, to: (member: Member) => Member) {
  await update($, crew, all => all.map(one => (one.id === id ? to(one) : one)))
}

async function infoOf($: EngineInterface, id: string): Promise<AgentInfo | undefined> {
  return (await $.agent.list().catch(() => [])).find(one => one.id === id)
}

const message = (id: string, direction: LiveMessage['direction'], at: number): LiveMessage => ({
  id: `${direction}-${id}-${at}`,
  direction,
  peer: `agent_${id}`,
  at,
})

/** Makes the agent of an accepted brief a member, once. If that can't be written, it is still found among `starts`. */
async function noteStart($: EngineInterface, start: Start, id: string, info: AgentInfo | undefined): Promise<Member> {
  start.id = id
  const member: Member = {
    ...start.member,
    id,
    address: info?.name ?? start.member.address,
    messages: [message(id, 'sent', start.member.startedAt)],
  }
  await update($, crew, all => (all.some(one => one.id === id) ? all : [...all, member])).catch(() => undefined)

  return member
}

/** The one brief of this type that waits for its agent; of several, the one with the agent's description. */
function startOf(type: AgentType, description: string): Start | undefined {
  const waiting = starts.filter(one => isWaiting(one) && one.member.type === type)
  const named = waiting.length > 1 ? waiting.filter(one => one.member.task === description) : waiting

  return named.length === 1 ? named[0] : undefined
}

/**
 * Who an agent is: null for one that isn't of our types, without `member` for
 * one whose brief isn't known. One that isn't noted yet is looked up, once.
 */
export async function memberOf(
  $: EngineInterface,
  agentId: string,
): Promise<{ type: AgentType; member?: Member } | null> {
  const noted = (await members($)).find(one => one.id === agentId)
  if (noted) return { type: noted.type, member: noted }
  let type = strangers.get(agentId)
  if (type === undefined) {
    const info = await infoOf($, agentId)
    if (!info) return null
    type = typeOf(info.type)
    const start = starts.find(one => one.id === agentId) ?? (type && startOf(type, info.description))
    if (start) return { type: start.member.type, member: await noteStart($, start, agentId, info) }
    // While a brief of its type waits, this may still turn out to be its agent.
    if (!starts.some(one => isWaiting(one) && one.member.type === type)) strangers.set(agentId, type)
  }

  return type && { type }
}

/** From "keep them" to "per task": agents that wait are gone, those at work are once they end. */
export async function letGo($: EngineInterface): Promise<void> {
  if (!(await members($)).some(one => one.state === 'idle' && !one.isGone)) return
  await update($, crew, all => all.map(one => (one.state === 'idle' ? { ...one, isGone: true } : one)))
}

/** After a /clear the new conversation knows no agent: those at work finish, the others are left out. */
async function forgetWaiting($: EngineInterface) {
  if ((await members($)).length === 0) return
  await update($, crew, all => all.filter(one => one.state === 'working').map(one => ({ ...one, isGone: true })))
}

// ---------- handing out work ----------

let asking: Promise<AgentMode | null> | undefined

/** The box that asks how agents work. Agents started at the same time wait for the same one. */
function chooseMode($: EngineInterface): Promise<AgentMode | null> {
  asking ??= askMode($)
    .then(async mode => {
      if (mode === 'task') await letGo($)
      return mode
    })
    .finally(() => {
      asking = undefined
    })

  return asking
}

const keyOf = (report: string) => norm(report, '')

/** Judges a brief and, when it is accepted, takes its handover file. */
async function acceptBrief($: EngineInterface, type: AgentType, prompt: string) {
  const [cwd, profile, home, all] = await Promise.all([
    $.session.cwd(),
    $.env.get('USERPROFILE'),
    $.env.get('HOME'),
    members($),
  ])
  // Nothing waits between the look at `claimed` and the claim: another brief may be judged right now.
  const verdict = briefVerdict(type, prompt, cwd, profile || home || undefined, [
    ...all.map(one => one.report),
    ...claimed,
  ])
  if ('deny' in verdict) return verdict
  claimed.add(keyOf(verdict.report))
  if (!(await $.fs.exists(verdict.report).catch(() => false))) return verdict
  claimed.delete(keyOf(verdict.report))

  return { deny: takenReason(verdict.report) }
}

/** What to do with a new agent; null while the mode is off. */
async function judgeStart($: EngineInterface, e: AgentSpawnInput) {
  const mode = await crewMode($)
  if (!mode) return null
  const type = typeOf(e.subagentType)
  if (e.parentAgentId !== undefined) return { deny: INSIDE_AGENT }
  if (!type || e.workflow) return { deny: OTHER_AGENT }
  if (e.isTeammate) return { deny: TEAMMATE }
  if (mode === 'ask' && !(await chooseMode($))) return { deny: NOT_CHOSEN }
  const startedAt = await $.clock.now()
  const brief = await acceptBrief($, type, e.prompt)
  if ('deny' in brief) return brief
  const { report, folder, prompt } = brief
  const start: Start = {
    id: '',
    member: {
      type,
      task: e.description,
      address: e.name ?? '',
      folder,
      report,
      state: 'working',
      isGone: false,
      isMissing: false,
      reminders: 0,
      startedAt,
      endedAt: null,
      context: null,
    },
  }
  starts.push(start)

  return { prompt, start }
}

/** The agent didn't start: its handover file is free again. */
function dropStart(start: Start) {
  if (!isWaiting(start)) return
  starts = starts.filter(one => one !== start)
  claimed.delete(keyOf(start.member.report))
}

/** An agent that wakes in another way than by a judged message, such as one written to just before it ended. */
async function judgeResume($: EngineInterface, id: string, subagentType: string) {
  if (!(await crewMode($))) return null
  const member = (await members($)).find(one => one.id === id)
  // One of our types that isn't noted was let go by a /clear.
  const isGone = member ? member.isGone : typeOf(subagentType) !== null

  return { isGone, isWaking: member !== undefined && member.state !== 'working' }
}

/** What to do with a message of the master; null for one that isn't more work for an agent of ours. */
async function judgeMore($: EngineInterface, to: unknown, text: unknown) {
  const mode = await crewMode($)
  if (!mode) return null
  const all = await members($)
  const was = all.find(one => one.id === to) ?? all.filter(one => one.address !== '' && one.address === to).pop()
  if (!was || was.state === 'working') return null
  if (was.isGone) return { deny: GONE }
  if (was.context && was.context.percent >= FULL_PERCENT) return { deny: fullReason(was.context.percent) }
  const chosen = mode === 'ask' ? await chooseMode($) : mode
  if (chosen !== 'keep') return { deny: chosen ? GONE : NOT_CHOSEN }
  const now = await $.clock.now()
  const brief = await acceptBrief($, was.type, typeof text === 'string' ? text : '')
  if ('deny' in brief) return brief
  const { report, folder, prompt } = brief
  let isAtWork = false
  await change($, was.id, one => {
    isAtWork = one.state === 'working'
    if (isAtWork) return one
    return {
      ...one,
      report,
      folder,
      state: 'working',
      isMissing: false,
      reminders: 0,
      startedAt: now,
      endedAt: null,
      messages: [...one.messages, message(one.id, 'sent', now)].slice(-MESSAGES),
    }
  })
  if (!isAtWork) return { prompt, report, was }
  // Another message gave it work meanwhile.
  claimed.delete(keyOf(report))

  return null
}

/** The message didn't reach the agent: it waits as before, and the handover file is free again. */
async function takeBack($: EngineInterface, was: Member, report: string) {
  claimed.delete(keyOf(report))
  await change($, was.id, one => (one.report === report ? was : one)).catch(() => undefined)
}

// ---------- the end of a piece of work ----------

async function isWritten($: EngineInterface, report: string): Promise<boolean> {
  return (await $.fs.exists(report)) && (await $.fs.read(report)).trim() !== ''
}

/** The handover file an agent is held for, or null when it may end. */
async function owedReport($: EngineInterface, id: string): Promise<string | null> {
  if (!starts.some(isWaiting) && (await members($)).length === 0) return null
  const member = (await memberOf($, id))?.member
  if (!member || member.state !== 'working' || (await isWritten($, member.report))) return null
  // Reminders are counted, not stops: a stop can come once more after the last one.
  const isHeld = member.reminders < REMINDERS
  await change($, id, one => (isHeld ? { ...one, reminders: one.reminders + 1 } : { ...one, isMissing: true }))

  return isHeld ? member.report : null
}

/** How full an agent's memory is, rounded down, so that 70% means no less. */
function contextOf(info: AgentInfo | undefined): Member['context'] {
  const { tokenCount: tokens, contextWindowSize: window } = info ?? {}

  return tokens && window ? { tokens, window, percent: Math.floor((tokens / window) * 100) } : null
}

/** Marks a member's end, and answers the handover file when it is missing. */
async function markEnd($: EngineInterface, id: string, status: AgentReportInput['status']): Promise<string | null> {
  const member = (await memberOf($, id))?.member
  if (!member) return null
  const [now, mode, isThere, info] = await Promise.all([
    $.clock.now(),
    crewMode($).catch(() => null),
    isWritten($, member.report).catch(() => true),
    infoOf($, id),
  ])
  // Before the user has chosen again, an agent waits for that choice.
  const isKept = (mode === 'keep' || mode === 'ask') && member.type !== 'reviewer' && status === 'completed'
  await change($, id, one => ({
    ...one,
    state: status === 'failed' ? 'failed' : 'idle',
    isGone: one.isGone || !isKept,
    isMissing: !isThere,
    endedAt: now,
    address: info?.name ?? one.address,
    context: contextOf(info) ?? one.context,
    messages: [...one.messages, message(id, 'received', now)].slice(-MESSAGES),
  }))

  return isThere ? null : member.report
}

// ---------- the events ----------

export function hookCrew(on: Parameters<Register>[0]): void {
  on('agent.spawn', async ($, e, next) => {
    // A fork the person starts.
    if (e.fork && e.tool_use_id === '') return next(e)
    if (e.resume) {
      const id = e.resume.agentId
      const resumed = await judgeResume($, id, e.subagentType).catch(() => null)
      if (resumed?.isGone) return { deny: GONE }
      const woken = await next(e)
      if (resumed?.isWaking && woken.deny === undefined) {
        await change($, id, one => ({ ...one, state: 'working', endedAt: null })).catch(() => undefined)
      }
      return woken
    }
    const judged = await judgeStart($, e).catch(() => null)
    if (judged === null) return next(e)
    if ('deny' in judged) return judged
    const { prompt, start } = judged
    const answer = await next({ ...e, prompt, background: true }).catch((error: unknown) => {
      dropStart(start)
      throw error
    })
    const id = answer.agentId
    if (id === undefined) dropStart(start)
    else await noteStart($, start, id, await infoOf($, id))

    return answer
  })

  // Only the master's own messages: an agent sends none.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const judged = await judgeMore($, e.to, e.message).catch(() => null)
    if (judged === null) return next(e)
    if ('deny' in judged) return judged
    const { prompt, report, was } = judged
    const sent = await next({ ...e, message: prompt }).catch(async (error: unknown) => {
      await takeBack($, was, report)
      throw error
    })
    const isDelivered =
      sent.deny === undefined && !sent.isError && (sent.result as { success?: boolean } | null)?.success !== false
    if (!isDelivered) await takeBack($, was, report)

    return sent
  })

  on('classic.SubagentStop', async ($, e, next) => {
    const stopped = await next(e)
    if (stopped.block !== undefined || stopped.preventContinuation) return stopped
    const report = await owedReport($, e.agent_id).catch(() => null)

    return report === null ? stopped : { ...stopped, block: reminder(report) }
  })

  // Every end comes by here, also of an agent that failed or was stopped.
  on('agent.report', async ($, e, next) => {
    const answer = await next(e)
    if (typeOf(e.subagentType) === null) return answer
    const missing = await markEnd($, e.agentId, e.status).catch(() => null)
    if (missing === null || answer.text === undefined) return answer

    return { ...answer, text: [answer.text.trim(), missingNote(missing)].filter(Boolean).join('\n\n') }
  })

  on('classic.SessionStart', { source: 'clear' }, async ($, e, next) => {
    const started = await next(e)
    await forgetWaiting($).catch(() => undefined)

    return started
  })

  // Other sessions don't see the types. A list that can't be read counts as off.
  on('agent.offer', async ($, e, next) => {
    if (typeOf(e.agent) === null || (await crewMode($).catch(() => null))) return next(e)

    return { isOffered: false }
  })
}
