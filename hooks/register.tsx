// master-session: the companion mod of the master-session skill.
//
// In a session registered as the master it is also the guard: it blocks code
// edits, code reading, git, and acting (not looking) with glab/gh (guard.ts).
//
// In a master session and in each of its sub-sessions it keeps a pane open
// that shows the group's sessions (and this session's own subagents): what
// each is doing, the folders and files it touches now, and how far through
// its task list it is. In a sub-session it also asks the model to keep its
// task list current, since that list is what the master's pane measures.
//
// Roles come from the transcripts on disk:
//   sub-session  its first prompt is the app's brief, naming the group's
//                shared notes folder (side-session-notes/local_<group>)
//   master       registered (the skill's command, or the skill's step 0 echo), or a session
//                that started sub-sessions (its transcript holds start_session)
// A master's groups are the notes folders its transcript mentions.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentWork, Me, Role, StepStatus, WorkView } from '../types'
import { addTouch, applyPlan, firstLine, touchOf } from './parse'
import {
  REGISTER_CMD,
  SHELL_TOOLS,
  dayOf,
  formatRegistry,
  isSessionId,
  parseRegistry,
  toolVerdict,
  type Folders,
} from './guard'
import { hookPublisher, roleChanged, startPublishing } from './publish'
import { configDir, knownSiblings, readAgents, readSessions } from './sessions'
import { STATE_COLOR, byAttention, overview, queuedLabel, stateLabel, stateOf } from './look'
import { summaryText } from './summary'
import { PANE, whileShown } from './watch'

/** The group summary's commands: the short name first, the original kept as an alias. */
const SUMMARY_COMMANDS = ['subs', 'sub-sessions'] as const
/** How often the pane's list is read while the pane is shown. */
const REFRESH_MS = 30_000

// Change a tag when that value's fields change: it declines what an
// earlier version stored, which outlives a reload.
const sessions = atom({ plugin: 'master-session', key: 'sessions' } as const, [], {
  shape: 'sessions-4',
})
const agents = atom({ plugin: 'master-session', key: 'agents' } as const, [], {
  shape: 'agents-4',
})
const agentWork = atom({ plugin: 'master-session', key: 'agentWork' } as const, {}, {
  shape: 'work-1',
})
const me = atom({ plugin: 'master-session', key: 'me' } as const, { role: 'none', groups: [] }, {
  shape: 'me-1',
})

const STEP_MARK: Record<StepStatus, string> = { completed: '✓', in_progress: '▸', pending: '○' }

let openedFor: Role = 'none'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const titleFor = (role: Role) =>
  role === 'master' ? 'Sub-sessions' : role === 'sub' ? 'Session group' : 'Sessions'

// ---------- the pane's list, and who this session is ----------

let refreshing: Promise<void> | undefined
let refreshedAt = -Infinity

/** Reads what the pane's list and /subs show. Who asks while it is being read waits for that. */
function refresh($: EngineInterface): Promise<void> {
  refreshing ??= readList($).finally(() => {
    refreshing = undefined
  })

  return refreshing
}

async function readList($: EngineInterface) {
  const now = await $.clock.now()
  refreshedAt = now
  const found = await readSessions($, now)
  if (!same(await read($, sessions), found.views)) await update($, sessions, () => found.views)
  if (!same(await read($, me), found.me)) await update($, me, () => found.me)
  const nextAgents = await readAgents($, now)
  if (!same(await read($, agents), nextAgents)) await update($, agents, () => nextAgents)
  openOnce($, found.me.role)
}

let list: { stop: () => void } | undefined

/** Keeps the list fresh while the pane is shown, until it is closed. */
function followList($: EngineInterface) {
  list?.stop()
  const following = whileShown(
    $,
    async () => {
      if ((await $.clock.now()) - refreshedAt >= REFRESH_MS) await refresh($)
    },
    () => following.stop(),
  )
  list = following
}

function openPane($: EngineInterface, role: Role) {
  $.ui
    .open({ id: PANE, title: titleFor(role) })
    .then(() => followList($))
    .catch(() => undefined)
}

const isToOpen = (role: Role) => role !== 'none' && openedFor !== role

/** The pane opens by itself in a master and in a sub-session, once each. */
function openOnce($: EngineInterface, role: Role) {
  if (!isToOpen(role)) return
  openedFor = role
  openPane($, role)
}

/** After each check of this session's role: the pane, and the note to the model, go by it. */
async function roleChecked($: EngineInterface, now: Me) {
  // It opens with its list read.
  if (isToOpen(now.role)) await refresh($).catch(() => undefined)
  const was = await read($, me)
  if (!same(was, now)) await update($, me, () => now)
  // A pane that is shown reads its list again at its next look.
  if (was.role !== now.role) refreshedAt = -Infinity
  openOnce($, now.role)
}

// ---------- the guard: registry and folders ----------

async function readRegistry($: EngineInterface) {
  const path = `${await configDir($)}/master-sessions.txt`
  const today = dayOf(await $.clock.now())
  const entries = parseRegistry(await $.fs.read(path).catch(() => ''), today)

  return { path, today, entries }
}

/** A /clear gives the same app session a new conversation id: the master stays
 *  registered through any of its app session's conversations. */
async function isRegistered($: EngineInterface): Promise<boolean> {
  const [id, { entries }] = await Promise.all([$.session.id(), readRegistry($)])

  if (entries.has(id)) return true
  if (entries.size === 0) return false

  return (await knownSiblings($, id)).some(one => entries.has(one))
}

/** Keeps a master in use registered: its date is renewed once a day, so the
 *  30-day expiry only drops masters nobody uses. After a /clear the new
 *  conversation's id is added in the same way. */
async function renewIfStale($: EngineInterface) {
  const [id, registry] = await Promise.all([$.session.id(), readRegistry($)])
  const day = registry.entries.get(id)
  if (day === registry.today || !isSessionId(id)) return
  if (day === undefined && !(await knownSiblings($, id)).some(one => registry.entries.has(one))) return
  registry.entries.set(id, registry.today)
  await $.fs.write(registry.path, formatRegistry(registry.entries))
}

/** Records this session as the master (true) or takes it, with all its app
 *  session's conversations, off the registry. */
async function setMaster($: EngineInterface, isMaster: boolean) {
  const id = await $.session.id()
  if (!isSessionId(id)) return
  const registry = await readRegistry($)
  if (isMaster) registry.entries.set(id, registry.today)
  else if (![id, ...(await knownSiblings($, id))].map(one => registry.entries.delete(one)).some(Boolean)) return
  await $.fs.write(registry.path, formatRegistry(registry.entries))
  roleChanged($)
}

async function guardFolders($: EngineInterface): Promise<Folders> {
  const claudeDir = await configDir($)
  const [cwd, temp, tmp, tmpdir, local, home, profile] = await Promise.all([
    $.session.cwd(),
    $.env.get('TEMP'),
    $.env.get('TMP'),
    $.env.get('TMPDIR'),
    $.env.get('LOCALAPPDATA'),
    $.env.get('HOME'),
    $.env.get('USERPROFILE'),
  ])
  // TEMP can be a short 8.3 path (C:/Users/JOHNSM~1/...) while tools pass the
  // long one, so the long form under LOCALAPPDATA is listed as well.
  const temps = [temp, tmp, tmpdir, local ? `${local}/Temp` : undefined].filter(dir => !!dir)
  const scratchDirs = temps.map(dir => `${dir}/claude`)
  const appData: string[] = []
  if (local) appData.push(`${local}/Claude-Data`)
  if (home) appData.push(`${home}/Library/Application Support/Claude`)

  return {
    cwd,
    home: profile || home || undefined,
    claudeDir,
    scratchDirs,
    supportDirs: [claudeDir, ...scratchDirs, ...appData],
  }
}

const MASTER_NOTE = [
  '# Master session',
  'This session is registered as the master session. Follow the master-session skill: load it',
  'with the Skill tool now if it is not loaded yet. A guard in the master-session plugin blocks',
  'code edits, code reading, git and acting with glab/gh in this session.',
].join('\n')

const SUB_SESSION_NOTE = [
  '# Master-session group',
  'This session is a sub-session: a master session coordinates its group and watches each',
  "sub-session's progress in a pane that reads your task list. Keep that list current: mark",
  'steps done as you finish them, and add steps when the work grows, so the master sees an',
  'accurate percentage. Leave hand-over notes and long reports in the shared notes folder',
  'named in your first message.',
].join('\n')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    for (const name of SUMMARY_COMMANDS) {
      await $.command.register({
        name,
        description:
          name === 'subs'
            ? 'Show what your master-session group is working on (also as text, for mobile)'
            : 'Same as /subs: what your master-session group is working on',
        // Answers while the session is busy too: a check from the phone mid-turn.
        immediate: true,
      })
    }
    startPublishing($, now => void roleChecked($, now).catch(() => undefined))
    // After a reload, a pane that stayed open.
    followList($)

    return next(e)
  })

  // /subs (and its longer name /sub-sessions) opens the pane where a surface
  // places one, and always answers the group as text: the mobile app (Remote
  // Control) draws no panes, but shows this. (/status can't be used: the
  // desktop app handles it itself and never passes it to Claude Code.)
  for (const command of SUMMARY_COMMANDS) {
    on('command.run', { command }, async $ => {
      await refresh($).catch(() => undefined)
      const { role } = await read($, me)
      openPane($, role)
      const text = summaryText(role, await read($, sessions), await read($, agents))

      // For the person alone: the model's context stays as it was.
      return { text, isTextDisplayOnly: true }
    })
  }

  // The skill's command registers this session as the master and runs the skill;
  // with `off` it takes the session off the registry and runs nothing. Installed
  // from the plugin the skill is /master-session:master-session; copied into
  // ~/.claude/skills by hand it is /master-session.
  for (const command of ['master-session:master-session', 'master-session']) {
    on('command.run', { command }, async ($, e, next) => {
      if (/^off\b/i.test(e.args.trim())) {
        const isOff = await setMaster($, false).then(
          () => true,
          () => false,
        )
        return {
          text: isOff
            ? 'This session is no longer the master: the master-session guard is off here.'
            : 'Could not update ~/.claude/master-sessions.txt, so this session is still the master.',
        }
      }
      await setMaster($, true).catch(() => undefined)

      return next(e)
    })
  }

  // A registered master is told to follow the skill (the skill triggers only
  // there); a sub-session is asked to keep the task list the master reads.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (await isRegistered($).catch(() => false)) {
      await renewIfStale($).catch(() => undefined)
      return {
        sections: [...composed.sections, { id: 'master-session:master', text: MASTER_NOTE, scope: 'session' }],
      }
    }
    const { role } = await read($, me)
    if (role !== 'sub') return composed

    return {
      sections: [
        ...composed.sections,
        { id: 'master-session:sub-session', text: SUB_SESSION_NOTE, scope: 'session' },
      ],
    }
  })

  // The guard: the register echo registers this session; only the user's `off`
  // command unregisters it (the model's Skill call with `off`, and shell commands
  // touching the registry, settings or plugins, are refused). In a registered
  // master, calls that touch code are refused. It fails open: an error here never
  // blocks a tool call.
  on('tool.call', async ($, e, next) => {
    const args = e as unknown as Record<string, unknown>
    try {
      const command = SHELL_TOOLS.has(e.tool) && typeof args.command === 'string' ? args.command.trim() : ''
      if (command === REGISTER_CMD) {
        await setMaster($, true)
        return next(e)
      }
      if (await isRegistered($)) {
        const folders = await guardFolders($)
        // Grep searches a file named outright whatever its glob says, so ask the disk what the path is.
        let pathKind: 'file' | 'dir' | undefined
        if (e.tool === 'Grep' && typeof args.path === 'string' && args.path) {
          const path = /^([A-Za-z]:|\/|~)/.test(args.path) ? args.path : `${folders.cwd}/${args.path}`
          const stat = await $.fs.stat(path.replace(/^~(?=[\\/]|$)/, folders.home ?? '~')).catch(() => undefined)
          if (stat?.kind === 'file' || stat?.kind === 'dir') pathKind = stat.kind
        }
        const deny = toolVerdict(e.tool, args, folders, pathKind)
        if (deny !== null) return { deny }
      }
    } catch {
      // Fail open.
    }

    // A subagent's own tool calls: remember the files it touches and its task list.
    if (e.agentId !== undefined) {
      const agentId = e.agentId
      try {
        const touch = touchOf(e.tool, args, await $.clock.now())
        const isPlan = e.tool === 'TodoWrite' || e.tool.endsWith('__update_plan')
        if (touch || isPlan) {
          await update($, agentWork, all => {
            const was = all[agentId] ?? { files: [], plan: [] }
            const now: AgentWork = {
              files: touch ? addTouch(was.files, touch) : was.files,
              plan: applyPlan(was.plan, e.tool, args),
            }
            return Object.fromEntries(Object.entries({ ...all, [agentId]: now }).slice(-30))
          })
        }
      } catch {
        // Never hold up a tool call over the pane.
      }
    }

    return next(e)
  })

  // This session's status file. Its tool.call hook stands beneath the guard
  // above, so a call the guard refuses is never counted.
  hookPublisher(on)

  // The pane: a list to scan, not a wall of cards. One line on top says how the
  // group is doing; each row leads with its name and state, then its progress,
  // what it is doing now, and where. Colour marks state only.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text } = table
    // Not every host's table carries Progress yet: a text bar stands in.
    const Progress = (table as Partial<typeof table>).Progress
    const sessionList = await read($, sessions)
    const agentList = await read($, agents)
    const { role } = await read($, me)
    const barWidth = Math.max(8, Math.min(24, (e.viewport?.columns ?? 40) - 20))

    const bar = (view: WorkView, percent: number) => {
      const steps = view.total > 0 ? `${view.done}/${view.total}` : `${Math.round(percent * 100)}%`
      if (Progress) return <Progress label={`${view.title} progress`} value={percent} valueText={steps} />
      const filled = Math.round(percent * barWidth)

      return (
        <Text>
          <Text color={STATE_COLOR[stateOf(view)] === 'subtle' ? 'subtle' : 'success'}>{'━'.repeat(filled)}</Text>
          <Text dimColor>{`${'─'.repeat(barWidth - filled)} ${steps}`}</Text>
        </Text>
      )
    }

    const row = (view: WorkView) => {
      const state = stateOf(view)
      const isSettled = state === 'done' || state === 'quiet'
      const latest = view.files[0]

      return (
        <Box key={view.id} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text bold={!isSettled} dimColor={isSettled} wrap="truncate-end">{view.title}</Text>
            <Text>
              {view.queued > 0 && <Text color="warning">{`${queuedLabel(view.queued)} · `}</Text>}
              <Text color={STATE_COLOR[state]}>{stateLabel(view)}</Text>
            </Text>
          </Box>
          <Box flexDirection="column" paddingLeft={2}>
            {view.percent !== null && bar(view, view.percent)}
            {view.steps.map((step, i) => (
              <Text
                key={`step-${i}`}
                bold={step.status === 'in_progress' && !isSettled}
                dimColor={step.status === 'pending' || isSettled}
                wrap="truncate-end"
              >
                <Text color={step.status === 'completed' ? 'success' : undefined}>{STEP_MARK[step.status]}</Text>
                {` ${firstLine(step.content, 140)}`}
              </Text>
            ))}
            {view.steps.length === 0 && view.current !== '' && (
              <Text dimColor={isSettled} wrap="wrap">{firstLine(view.current, 140)}</Text>
            )}
            {view.finished.length > 0 && (
              <Text dimColor wrap="truncate-end">
                {`Done earlier · ${view.finished.length}: ${view.finished.slice(0, 2).map(one => firstLine(one, 60)).join(' · ')}`}
              </Text>
            )}
            {view.percent === null && view.current === '' && <Text dimColor>No task list yet</Text>}
            {view.folders.length > 0 && (
              <Text dimColor wrap="truncate-end">{`in ${view.folders.join(', ')}`}</Text>
            )}
            {!isSettled && latest !== undefined && (
              <Text dimColor wrap="truncate-start">{`${latest.action} ${latest.path}`}</Text>
            )}
          </Box>
        </Box>
      )
    }

    const section = (heading: string, views: WorkView[], empty?: string) => (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold>{heading}</Text>
          {views.length > 1 && <Text dimColor wrap="truncate-start">{overview(views)}</Text>}
        </Box>
        {views.length === 0 && empty !== undefined && <Text dimColor wrap="wrap">{empty}</Text>}
        {byAttention(views).map(row)}
      </Box>
    )

    const masters = sessionList.filter(view => view.role === 'master')
    const rest = role === 'none' ? sessionList : sessionList.filter(view => view.role !== 'master')

    return (
      <Box flexDirection="column" gap={1}>
        {role === 'sub' &&
          section('Master', masters, 'Not found yet. It shows once the master writes to its transcript.')}
        {role === 'master' &&
          section(
            `Sub-sessions · ${rest.length}`,
            rest,
            'None yet. Sessions you start from here show up with their task-list progress.',
          )}
        {role === 'sub' && section(`Other sub-sessions · ${rest.length}`, rest, 'No other sub-sessions in this group.')}
        {role === 'none' &&
          section(
            `Active in the last 30 minutes · ${rest.length}`,
            rest,
            'No other session was active. Register a master with /master-session:master-session to follow a group here.',
          )}
        {agentList.length > 0 && section(`Subagents · ${agentList.length}`, agentList)}
      </Box>
    )
  })
}
