// The master agent mode's agents, from the brief that starts each one to the
// handover file it ends with. What they may do meanwhile is in crew-guard.ts.
//
// Who is at work is kept in the state, which outlives a reload of the plugin,
// and in this module, which outlives a /clear or a resume: there the engine
// empties the state between session.end and SessionStart.
// Every hook passes its event on when something in it fails, but for a choice
// the user made that can't be saved: that refuses the start. Waiting on
// another hook's promise is a hook's own time, and past its budget the engine
// goes on without it: so none does.
import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentReportInput, AgentSpawnInput, EngineInterface, Register } from 'claude-code'

import type { AgentMode, AgentType, LiveMessage, Member, PlanStep } from '../types'
import {
  GONE,
  INSIDE_AGENT,
  NOT_CHOSEN,
  OTHER_AGENT,
  TEAMMATE,
  askingReason,
  atWorkReason,
  briefVerdict,
  failedReason,
  fullReason,
  missingNote,
  namesOther,
  noFolderReason,
  reminder,
  takenReason,
} from './crew-brief'
import { typeOf } from './crew-guard'
import { MODE_TOLD, askMode, carryCrewMode, crewMode, modeNow, noteEnd, tellMode } from './crew-mode'
import { norm } from './guard'
import { carryAgentWork, swapPlan } from './sessions'

export { briefVerdict, readBrief } from './crew-brief'

/** How often an agent is held for its handover file before it may end without. */
export const REMINDERS = 2
/** An agent whose memory is this full, in percent, gets no more work. */
export const FULL_PERCENT = 70
/** How long an agent that is gone still shows. */
export const GONE_MS = 60_000
/** Messages kept for each member. */
const MESSAGES = 10

const crew = atom({ plugin: 'master-session', key: 'crew' } as const, null, {
  shape: 'crew-2',
})

// ---------- members ----------

/**
 * An accepted brief whose agent is starting: its first events come before its
 * start has answered. `id` is '' until known, and a guess until that answer.
 */
type Start = { id: string; member: Omit<Member, 'id' | 'messages'> }

/** Those whose agent isn't known to be in the state yet. */
let starts: Start[] = []
const isWaiting = (start: Start) => start.id === ''
/** Handover files given to a brief in this session. */
const claimed = new Set<string>()
/** Agents that were looked up and aren't members: null for another type than ours. */
const strangers = new Map<string, AgentType | null>()

/** The members as last written, or as the last conversation left them, for when the engine has emptied the state. */
let lastKnown: Member[] | undefined

/** The mode's agents, in the order they started. */
export async function members($: EngineInterface): Promise<Member[]> {
  return (await read($, crew)) ?? lastKnown ?? []
}

/** Changes the members. `to` runs again when another event wrote meanwhile: its last run counts. */
async function write($: EngineInterface, to: (all: Member[]) => Member[]): Promise<void> {
  lastKnown = (await update($, crew, all => to(all ?? lastKnown ?? []))) ?? []
}

/** Changes a member, and answers what it was before: undefined when it is no member any more. */
async function change($: EngineInterface, id: string, to: (member: Member) => Member): Promise<Member | undefined> {
  const before: { member?: Member } = {}
  await write($, all => {
    before.member = all.find(one => one.id === id)
    return all.map(one => (one.id === id ? to(one) : one))
  })

  return before.member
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
  const guessed = start.id
  if (guessed !== id && !starts.includes(start)) starts.push(start)
  start.id = id
  strangers.delete(id)
  const member: Member = {
    ...start.member,
    id,
    address: info?.name ?? start.member.address,
    messages: [message(id, 'sent', start.member.startedAt)],
  }
  await write($, all => {
    // Meanwhile its start answered with another id, or it is in the state and may have been left out by a /clear.
    if (start.id !== id || !starts.includes(start)) return all
    const others = guessed === id ? all : all.filter(one => one.id !== guessed)
    return others.some(one => one.id === id) ? others : [...others, member]
  }).catch(() => undefined)

  return member
}

/** The one brief that waits for an agent of this type with this task, if the agent isn't older than the brief. */
function startOf(type: AgentType, { description, startTime }: AgentInfo): Start | undefined {
  const [start, ...others] = starts.filter(
    one =>
      isWaiting(one) &&
      one.member.type === type &&
      one.member.task === description &&
      !(startTime < one.member.startedAt),
  )

  return others.length === 0 ? start : undefined
}

/**
 * Who an agent is: null for one that isn't of our types, without `member` for
 * one whose brief isn't known. One that isn't noted yet is looked up, once.
 */
export async function memberOf(
  $: EngineInterface,
  agentId: string,
): Promise<{ type: AgentType; member?: Member } | null> {
  // Another event of this agent may note its start, and a third one drop it, while this one looks.
  const known = starts
  const noted = (await members($)).find(one => one.id === agentId)
  if (noted) {
    starts = starts.filter(one => one.id !== agentId)
    return { type: noted.type, member: noted }
  }
  let type = strangers.get(agentId)
  if (type === undefined) {
    const info = await infoOf($, agentId)
    if (!info) return null
    type = typeOf(info.type)
    const start = [...known, ...starts].find(one => one.id === agentId) ?? (type && startOf(type, info))
    if (start) return { type: start.member.type, member: await noteStart($, start, agentId, info) }
    // While a brief of its type waits, this may still turn out to be its agent.
    if (!starts.some(one => isWaiting(one) && one.member.type === type)) strangers.set(agentId, type)
  }

  return type && { type }
}

/** From "keep them" to "per task": agents that wait are gone, those at work are once they end. */
export async function letGo($: EngineInterface): Promise<void> {
  if (!(await members($)).some(one => one.state === 'idle' && !one.isGone)) return
  await write($, all => all.map(one => (one.state === 'idle' ? { ...one, isGone: true } : one)))
}

/**
 * After a /clear, or a resume into another conversation, that one knows none of
 * the agents before: those at work finish, the others are left out.
 */
async function forgetEarlier($: EngineInterface, isCleared: boolean) {
  const id = await $.session.id()
  const isEarlier = ({ conversation }: Pick<Member, 'conversation'>) => isCleared || conversation !== id
  const all = await members($)
  starts = starts.filter(one => isWaiting(one) || !isEarlier(one.member) || !all.some(({ id }) => id === one.id))
  // One that is starting will be noted as going, too.
  for (const one of starts) if (isEarlier(one.member)) one.member = { ...one.member, isGone: true }
  if (!all.some(isEarlier)) return
  const left = (all: Member[]) =>
    all
      .filter(one => !isEarlier(one) || one.state === 'working')
      .map(one => (isEarlier(one) ? { ...one, isGone: true } : one))
  // Also when the state was emptied and can't be written now.
  lastKnown = lastKnown && left(lastKnown)
  await write($, left)
}

// ---------- handing out work ----------

/** The signal of the call whose box is open. One that was abandoned blocks nobody. */
let asking: AbortSignal | undefined

/** Has the user choose how agents work. While a box is open, every other call is refused at once. */
async function chooseMode(
  $: EngineInterface,
  signal: AbortSignal,
  again: Parameters<typeof askingReason>[0],
): Promise<{ mode: AgentMode } | { deny: string }> {
  if (asking && !asking.aborted) return { deny: askingReason(again) }
  asking = signal
  try {
    const mode = await askMode($)
    if (!mode) return { deny: NOT_CHOSEN }
    if (mode === 'task') await letGo($).catch(() => undefined)
    // Not waited for: the call that this belongs to goes first.
    tellMode($, mode).catch(() => undefined)
    return { mode }
  } catch (error) {
    return { deny: failedReason(error) }
  } finally {
    if (asking === signal) asking = undefined
  }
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
  // What can't be looked up is no reason to refuse.
  const [isTaken, isFolder] = await Promise.all([
    $.fs.exists(verdict.report).catch(() => false),
    $.fs.exists(verdict.folder).catch(() => true),
  ])
  if (!isTaken && isFolder) return verdict
  claimed.delete(keyOf(verdict.report))

  return { deny: isTaken ? takenReason(verdict.report) : noFolderReason(verdict.folder) }
}

/** What to do with a new agent; null while the mode is off. */
async function judgeStart($: EngineInterface, e: AgentSpawnInput, signal: AbortSignal) {
  const mode = await crewMode($)
  if (!mode) return null
  const type = typeOf(e.subagentType)
  if (e.parentAgentId !== undefined) return { deny: INSIDE_AGENT }
  if (!type || e.workflow) return { deny: OTHER_AGENT }
  if (e.isTeammate) return { deny: TEAMMATE }
  const choice = mode === 'ask' ? await chooseMode($, signal, 'Start this one') : { mode }
  if ('deny' in choice) return choice
  const startedAt = await $.clock.now()
  const conversation = await $.session.id()
  const brief = await acceptBrief($, type, e.prompt)
  if ('deny' in brief) return brief
  const { report, folder, prompt } = brief
  const start: Start = {
    id: '',
    member: {
      conversation,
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

/** The agent didn't start: its handover file is free again, and an agent taken for it is no member. */
async function dropStart($: EngineInterface, start: Start) {
  starts = starts.filter(one => one !== start)
  claimed.delete(keyOf(start.member.report))
  if (isWaiting(start)) return
  await write($, all => all.filter(one => one.id !== start.id)).catch(() => undefined)
}

/** An agent that wakes in another way than by a judged message, such as one written to just before it ended. */
async function judgeResume($: EngineInterface, id: string, subagentType: string) {
  const member = (await members($)).find(one => one.id === id)
  // Gone stays gone, also once the mode is off.
  if (member?.isGone) return { isGone: true, isWaking: false }
  if ((!member && typeOf(subagentType) === null) || !(await crewMode($))) return null

  // One of our types that isn't noted was let go by a /clear.
  return { isGone: !member, isWaking: member !== undefined && member.state !== 'working' }
}

/** What to do with a message of the master; null for one that isn't more work for an agent of ours. */
async function judgeMore($: EngineInterface, to: unknown, text: string, signal: AbortSignal) {
  const all = await members($)
  const was = all.find(one => one.id === to) ?? all.filter(one => one.address !== '' && one.address === to).pop()
  if (!was) return null
  // Both hold with the mode off too: gone stays gone, and nobody would follow a second brief.
  if (was.state === 'working') return namesOther(text, was.report) ? { deny: atWorkReason(was) } : null
  if (was.isGone) return { deny: GONE }
  const mode = await crewMode($)
  if (!mode) return null
  if (was.context && was.context.percent >= FULL_PERCENT) return { deny: fullReason(was.context.percent) }
  const choice = mode === 'ask' ? await chooseMode($, signal, 'Send this') : { mode }
  if ('deny' in choice) return choice
  if (choice.mode !== 'keep') return { deny: GONE }
  const now = await $.clock.now()
  const brief = await acceptBrief($, was.type, text)
  if ('deny' in brief) return brief
  const { report, folder, prompt } = brief
  const isFree = (one: Member) => one.state !== 'working' && !one.isGone
  const before = await change($, was.id, one =>
    isFree(one)
      ? {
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
      : one,
  )
  if (before && isFree(before)) {
    // Cleared before the message goes out: the agent's first call may be its new list.
    const plan = await swapPlan($, was.id, []).catch(() => [])
    return { prompt, report, was: before, plan }
  }
  // Meanwhile another message gave it work, or it was let go.
  claimed.delete(keyOf(report))

  return { deny: before?.state === 'working' ? atWorkReason(before) : GONE }
}

/** The message didn't reach the agent: it waits as before, unless it was let go meanwhile, and the handover file is free again. */
async function takeBack($: EngineInterface, was: Member, report: string, plan: PlanStep[]) {
  claimed.delete(keyOf(report))
  if (plan.length > 0) await swapPlan($, was.id, plan).catch(() => undefined)
  await change($, was.id, one =>
    one.report === report ? { ...was, isGone: one.isGone || was.isGone } : one,
  ).catch(() => undefined)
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
  const isHeld = (one: Member) => one.state === 'working' && one.reminders < REMINDERS
  const before = await change($, id, one =>
    isHeld(one) ? { ...one, reminders: one.reminders + 1 } : { ...one, isMissing: one.state === 'working' || one.isMissing },
  )

  // One that couldn't be counted would come again and again.
  return before && isHeld(before) ? before.report : null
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
    const judged = await judgeStart($, e, next.signal).catch(() => null)
    if (judged === null) return next(e)
    if ('deny' in judged) return judged
    const { prompt, start } = judged
    const answer = await next({ ...e, prompt, background: true }).catch(async (error: unknown) => {
      await dropStart($, start)
      throw error
    })
    const id = answer.agentId
    if (id === undefined) await dropStart($, start)
    else await noteStart($, start, id, await infoOf($, id))

    return answer
  })

  // Only the master's own messages: an agent sends none.
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const judged = await judgeMore($, e.to, typeof e.message === 'string' ? e.message : '', next.signal).catch(() => null)
    if (judged === null) return next(e)
    if ('deny' in judged) return judged
    const { prompt, report, was, plan } = judged
    const sent = await next({ ...e, message: prompt }).catch(async (error: unknown) => {
      await takeBack($, was, report, plan)
      throw error
    })
    const isDelivered =
      sent.deny === undefined && !sent.isError && (sent.result as { success?: boolean } | null)?.success !== false
    if (!isDelivered) await takeBack($, was, report, plan)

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

  // A /clear ends one conversation, and the same session goes on in another.
  on('session.end', async ($, e, next) => {
    noteEnd(e.sessionId, e.reason === 'clear')
    // The state is emptied next, and agents at work go on.
    if (e.reason === 'clear' || e.reason === 'resume') {
      await members($)
        .then(all => {
          // The state knows more after a reload: what the copy before it noted.
          lastKnown = all
          return carryAgentWork($, all.filter(one => one.state === 'working').map(one => one.id))
        })
        .catch(() => undefined)
    }

    return next(e)
  })

  // A new conversation hasn't been told how agents work, and a summary can leave it out.
  for (const source of ['clear', 'compact'] as const) {
    on('classic.SessionStart', { source }, async ($, e, next) => {
      const started = await next(e)
      // An agent's own conversation is compacted too.
      if (e.agent_id !== undefined) return started
      const isCleared = source === 'clear'
      if (isCleared) await forgetEarlier($, true).catch(() => undefined)
      const mode = await (isCleared ? carryCrewMode($) : modeNow($)).catch(() => null)
      if (mode === null) return started

      return { ...started, additionalContext: [...(started.additionalContext ?? []), MODE_TOLD[mode]] }
    })
  }

  for (const source of ['resume', 'fork'] as const) {
    on('classic.SessionStart', { source }, async ($, e, next) => {
      const started = await next(e)
      await forgetEarlier($, false).catch(() => undefined)

      return started
    })
  }

  // Other sessions don't see the types. What was known last counts only while the list can't be read.
  on('agent.offer', async ($, e, next) => {
    if (typeOf(e.agent) === null) return next(e)
    const mode = await crewMode($).catch(() => modeNow($)).catch(() => null)

    return mode === null ? { isOffered: false } : next(e)
  })
}
