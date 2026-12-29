// How master agent's agents show: each as a session of the group would, around
// this session in the middle. The pane and /subs both go by it.
//
// The mode is read once for each conversation, and again when it is changed or
// somebody asks: the pane looks at its group twice a second, in every session.
import type { AgentInfo, EngineInterface } from 'claude-code'

import type { AgentMode, AgentWork, Group, LiveStatus, Member } from '../types'
import { GONE_MS, members } from './crew'
import { crewMode, type CrewMode } from './crew-mode'
import { deriveState } from './live'
import { shortPath, stepsOf } from './parse'
import { ownAppId, ownStatus } from './publish'
import { agentWorkNow, knownSiblings } from './sessions'

/** The mode's agents, and this session, which the master in the middle is. */
export type Crew = { mode: CrewMode; own: LiveStatus; members: LiveStatus[] }

export const MODE_NAMES: Record<AgentMode, string> = { keep: 'Keep them', task: 'Per task' }
/** Nodes around the middle. */
export const MAX_OTHERS = 12

const APP_ID = 'agent_'
export const isAgent = (status: LiveStatus) => status.appId.startsWith(APP_ID)
/** How messages name a session: also one the app does not know. */
export const keyOf = (status: LiveStatus) => status.appId || status.id

// ---------- the mode ----------

/** How long a list that can't be read counts as one without this session. */
const RETRY_MS = 30_000

/** The mode as last read, in which conversation and app session, and until when that stands. */
let seen: { id: string; appId: string; mode: CrewMode | null; until: number } | undefined
/** Counts the reads as they begin: one that is overtaken changes nothing. */
let begun = 0
let landed = 0

/**
 * This session's mode, null when it is off or its list can't be read. The list
 * is read for a conversation that wasn't asked about yet, and with `isFresh`.
 */
export async function modeNow($: EngineInterface, isFresh = false): Promise<CrewMode | null> {
  const id = await $.session.id()
  const now = await $.clock.now()
  if (!isFresh && seen?.id === id && now < seen.until) {
    // The app can know this session later than the list.
    seen.appId ||= ownAppId()
    return seen.mode
  }
  begun += 1
  const turn = begun
  const before = seen
  let until = Infinity
  const mode = await crewMode($).catch(() => {
    until = now + RETRY_MS
    return null
  })
  const appId = ownAppId()
  // After a /clear the app lists the new conversation a moment late: until then the mode is as it was.
  const isCleared = before !== undefined && before.id !== id && appId !== '' && before.appId === appId
  if (mode === null && isCleared && !(await knownSiblings($, id)).includes(before.id)) return before.mode
  if (turn > landed) {
    landed = turn
    seen = { id, appId, mode, until }
  }

  return seen?.id === id ? seen.mode : mode
}

// ---------- the agents ----------

function contextOf(member: Member, info: AgentInfo | undefined): LiveStatus['context'] {
  const { tokenCount: tokens, contextWindowSize: window } = info ?? {}

  return tokens && window ? { tokens, window, percent: Math.floor((tokens / window) * 100) } : member.context
}

/** An agent as the pane draws a session. `ownKey` names this session, which its reports go to. */
export function memberStatus(
  member: Member,
  info: AgentInfo | undefined,
  work: AgentWork | undefined,
  ownKey: string,
  now: number,
): LiveStatus {
  const { id, type, task, folder, report, state, startedAt, endedAt } = member
  const steps = stepsOf(work?.plan ?? [], state === 'idle')

  return {
    v: 1,
    id,
    // No app id, so that nothing offers to open it.
    appId: `${APP_ID}${id}`,
    role: 'none',
    groups: [],
    startedTitles: [],
    title: `${type}: ${task}`,
    cwd: folder,
    ...deriveState({
      status: state === 'working' ? 'busy' : 'idle',
      endReason: state === 'failed' ? 'error' : undefined,
      steps,
    }),
    steps,
    finished: [],
    files: (work?.files ?? []).map(one => ({ ...one, path: shortPath(one.path, folder) })),
    agents: [],
    // A report the master received is one this agent sent.
    messages: member.messages
      .filter(one => one.direction === 'received')
      .map(one => ({ ...one, direction: 'sent', peer: ownKey })),
    context: contextOf(member, info),
    tookMs: endedAt === null ? null : endedAt - startedAt,
    at: endedAt ?? now,
    report,
  }
}

const isShown = ({ isGone, endedAt }: Member, now: number) => !isGone || endedAt === null || now - endedAt < GONE_MS

/** This session and its agents as they are now, or null when the mode is off. */
export async function crewNow($: EngineInterface, now: number): Promise<Crew | null> {
  const mode = await modeNow($)
  if (mode === null) return null
  const [own, all, infos, work] = await Promise.all([
    ownStatus($, now),
    members($),
    $.agent.list().catch(() => [] as AgentInfo[]),
    agentWorkNow($),
  ])
  const shown = all.filter(one => isShown(one, now))
  const briefs = shown.flatMap(one => one.messages.filter(({ direction }) => direction === 'sent'))

  return {
    mode,
    own: { ...own, messages: [...own.messages, ...briefs] },
    members: shown.map(one =>
      memberStatus(one, infos.find(({ id }) => id === one.id), work[one.id], keyOf(own), now),
    ),
  }
}

/**
 * The group with this session as the master in the middle, and its agents
 * around it. What else stood there stays when this session is a master; a
 * sub-session keeps its own master alone. Without a crew the group stays as it is.
 */
export function withCrew(group: Omit<Group, 'dots'>, crew: Crew | null): Omit<Group, 'dots'> {
  if (crew === null) return group
  const { me, center } = group
  const above = me.role === 'sub' ? center : null
  const sessions = me.role === 'master' ? group.others : []
  const around = [...crew.members, ...sessions]
  const chosen = new Set(
    [...around]
      .sort((a, b) => Number(a.state === 'idle') - Number(b.state === 'idle') || b.at - a.at)
      .slice(0, MAX_OTHERS - (above ? 1 : 0)),
  )

  return {
    me: { role: 'master', groups: me.groups },
    ownId: crew.own.id,
    center: { ...crew.own, role: 'master', ...(above && { startedIn: above.appId }) },
    // In an order of their own: who was active last changes all the time.
    others: [...(above ? [above] : []), ...around.filter(one => chosen.has(one))],
    crew: crew.mode,
  }
}
