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

/** This session's own part: its role and the groups (notes-folder ids) it is in. */
export type Me = { role: Role; groups: string[] }

declare module 'claude-code' {
  interface PluginState {
    'master-session': {
      sessions: Shaped<WorkView[]>
      agents: Shaped<WorkView[]>
      agentWork: Shaped<Record<string, AgentWork>>
      me: Shaped<Me>
    }
  }
}
