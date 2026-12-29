// How master agent's agents show: each as a session of the group would, around
// this session in the middle. The pane and /subs both go by it.
import type { AgentInfo, EngineInterface } from 'claude-code'

import type { AgentMode, AgentWork, Group, LiveStatus, Member } from '../types'
import { GONE_MS, members } from './crew'
import { modeNow, type CrewMode } from './crew-mode'
import { AGENT_APP_ID, deriveState, isStartedBy } from './live'
import { shortPath, stepsOf } from './parse'
import { ownStatus } from './publish'
import { agentWorkNow } from './sessions'

/** The mode's agents, and this session, which the master in the middle is. */
export type Crew = { mode: CrewMode; own: LiveStatus; members: LiveStatus[] }

export const MODE_NAMES: Record<AgentMode, string> = { keep: 'Keep them', task: 'Per task' }
/** Nodes around the middle. */
export const MAX_OTHERS = 12

/** How messages name a session: also one the app does not know. */
export const keyOf = (status: LiveStatus) => status.appId || status.id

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
    appId: `${AGENT_APP_ID}${id}`,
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

/** This session and its crew as last read. */
let lastOwn: LiveStatus | undefined
let lastCrew: Crew | undefined

/** This session's status. While it can't be read, as when its folder is gone, the last one: its agents go on. */
async function ownOrLast($: EngineInterface, now: number, id: string): Promise<LiveStatus> {
  try {
    lastOwn = await ownStatus($, now)
  } catch (error) {
    if (lastOwn?.id !== id) throw error
  }

  return lastOwn
}

/**
 * This session and its agents as they are now, or null when the mode is off.
 * What can't be read leaves the crew as it was last in this conversation, or null.
 */
export async function crewNow($: EngineInterface, now: number): Promise<Crew | null> {
  const mode = await modeNow($)
  if (mode === null) return null
  const id = await $.session.id()
  try {
    lastCrew = await readCrew($, now, mode, id)
  } catch {
    if (lastCrew?.own.id !== id) return null
  }

  return { ...lastCrew, mode }
}

async function readCrew($: EngineInterface, now: number, mode: CrewMode, ownId: string): Promise<Crew> {
  const [own, all, infos, work] = await Promise.all([
    ownOrLast($, now, ownId),
    members($),
    $.agent.list().catch(() => [] as AgentInfo[]),
    agentWorkNow($),
  ])
  const shown = all.filter(one => isShown(one, now))
  const briefs = shown.flatMap(one => one.messages.filter(({ direction }) => direction === 'sent'))

  return {
    mode,
    own: {
      ...own,
      // Each has a circle of its own, or had one.
      agents: own.agents.filter(one => !all.some(({ id }) => id === one.id)),
      messages: [...own.messages, ...briefs],
    },
    members: shown.map(one =>
      memberStatus(one, infos.find(({ id }) => id === one.id), work[one.id], keyOf(own), now),
    ),
  }
}

/**
 * The group with this session as the master in the middle, and its agents
 * around it. Of the group's sessions a master's stay; one that was started by
 * another session keeps that one, and those that it started itself. Without a
 * crew the group stays as it is.
 */
export function withCrew(group: Omit<Group, 'dots'>, crew: Crew | null): Omit<Group, 'dots'> {
  if (crew === null) return group
  const { own } = crew
  const { me, center } = group
  const above =
    me.role === 'sub' ? center : group.others.find(one => one.appId !== '' && one.appId === own.startedIn)
  const sessions =
    me.role !== 'master' ? [] : own.startedIn ? group.others.filter(one => isStartedBy(own, one)) : group.others
  const around = [...crew.members, ...sessions]
  const chosen = new Set(
    [...around]
      .sort((a, b) => Number(a.state === 'idle') - Number(b.state === 'idle') || b.at - a.at)
      .slice(0, MAX_OTHERS - (above ? 1 : 0)),
  )

  return {
    me: { role: 'master', groups: me.groups },
    ownId: own.id,
    center: { ...own, role: 'master', ...(above && { startedIn: above.appId }) },
    // In an order of their own: who was active last changes all the time.
    others: [...(above ? [above] : []), ...around.filter(one => chosen.has(one))],
    crew: crew.mode,
  }
}
