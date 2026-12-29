export type StepStatus = 'pending' | 'in_progress' | 'completed'

export type PlanStep = { content: string; status: StepStatus }

/** One file (or folder, for a search) a session or agent touched. */
export type Touch = { path: string; action: string; at: number }

/** A session's part in a master-session group. */
export type Role = 'master' | 'sub' | 'none'

/** What the pane draws for one session or one subagent. */
export type WorkView = {
  id: string
  kind: 'session' | 'agent'
  role: Role
  title: string
  cwd: string
  status: string
  isActive: boolean
  done: number
  total: number
  /** 0 to 1, or null when there is no task list to measure by. */
  percent: number | null
  current: string
  /** The current task list, each step marked done, running or not started. */
  steps: PlanStep[]
  /** Steps finished in earlier task lists (earlier requests, cleared conversations), newest first. */
  finished: string[]
  folders: string[]
  files: Touch[]
  /** Messages waiting in its queue: sent while it was busy, not yet taken in. */
  queued: number
}

/** What the tool.call hook has seen a subagent do. */
export type AgentWork = { files: Touch[]; plan: PlanStep[] }

/** This session's own part: its role, the groups (notes-folder ids) it is in, and whether it is in master agent. */
export type Me = { role: Role; groups: string[]; isCrew?: true }

/** What a session is doing, as its status record says. */
export type LiveState = 'working' | 'waiting' | 'idle'

/** Why a waiting session needs the user. */
export type WaitReason = 'approval' | 'question' | 'error' | 'steps'

export type LiveAgent = { id: string; title: string; status: string; done: number; total: number }

/** peer: the other session's app id (`local_…`), or '' when unknown. */
export type LiveMessage = {
  id: string
  direction: 'sent' | 'received'
  peer: string
  at: number
  takenAt?: number
}

/** The agents of the master agent mode, dispatched as `master-session:<type>`. */
export type AgentType =
  | 'explorer'
  | 'analyst'
  | 'planner'
  | 'implementer'
  | 'tester'
  | 'reviewer'
  | 'docs-writer'
  | 'git-agent'

/** How those agents work: each stays until the session ends, or does one task and is gone. */
export type AgentMode = 'keep' | 'task'

/** The status record a session publishes: no message text, no file contents. */
export type LiveStatus = {
  v: 1
  id: string
  appId: string
  role: Role
  groups: string[]
  /** The group its brief named, or null when nobody started it. Left out when not known, and by an earlier version. */
  startedIn?: string | null
  startedTitles: string[]
  title: string
  cwd: string
  state: LiveState
  why: WaitReason | null
  steps: PlanStep[]
  finished: string[]
  files: Touch[]
  agents: LiveAgent[]
  messages: LiveMessage[]
  context: { tokens: number; window: number; percent: number } | null
  tookMs: number | null
  at: number
  /** An agent's latest handover file. No session has one, and no status file. */
  report?: string
}

/** One agent of the master agent mode, from its first brief on. */
export type Member = {
  id: string
  /** The conversation that started it. */
  conversation: string
  type: AgentType
  /** The Agent call's description. */
  task: string
  /** The name SendMessage knows it by, or ''. */
  address: string
  /** Where its brief sends it, and the handover file it names: both absolute. */
  folder: string
  report: string
  state: 'working' | 'idle' | 'failed'
  /** It can't be given more work. After a /clear also one that is still at work. */
  isGone: boolean
  /** It ended without its handover file. */
  isMissing: boolean
  /** How often it was held for that file, in this piece of work. */
  reminders: number
  startedAt: number
  endedAt: number | null
  /** How full its memory was when it ended last. */
  context: LiveStatus['context']
  /** As the master sees them: a brief is sent, a report received. `peer` is `agent_<id>`. */
  messages: LiveMessage[]
}

/** Messages on their way: `from` and `to` are session ids (`LiveStatus.id`), `at` is when they set off, in ms. */
export type Dot = { from: string; to: string; count: number; at: number }

/**
 * `center` is null while no master is known, or when it is archived, and outside
 * any group. `ownId` is this session's id among them, left out when it is not there.
 * `crew` is how agents work, in master agent alone: then this session is the
 * center, and its agents are among the others.
 */
export type Group = {
  me: Me
  ownId?: string
  center: LiveStatus | null
  others: LiveStatus[]
  dots: Dot[]
  crew?: AgentMode | 'ask'
}

/** The pane's pulse: what the person set, and whether their system asks for less motion. */
export type Motion = { isOn: boolean; isReduced: boolean }

declare module 'claude-code' {
  interface PluginState {
    'master-session': {
      sessions: Shaped<WorkView[]>
      agents: Shaped<WorkView[]>
      agentWork: Shaped<Record<string, AgentWork>>
      me: Shaped<Me>
      /** What the diagram draws; null until it is first read, and while nobody follows it. */
      group: Shaped<Group | null>
      /** The session whose details the pane shows: its app id, which a /clear keeps, or without one its own. */
      opened: Shaped<string | null>
      /** The session the app would not open, named as in `opened`. */
      refused: Shaped<string | null>
      /** The master agent mode's agents, in the order they started; null until the first, and after the engine emptied it. */
      crew: Shaped<Member[] | null>
      motion: Shaped<Motion>
      /** How many drawings took another's place: each asks for a redraw. */
      swaps: Shaped<number>
    }
  }
}
