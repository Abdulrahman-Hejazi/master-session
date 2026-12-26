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

import type { AgentWork, Group, Me, Role } from '../types'
import { fromTranscript } from './live'
import { addTouch, applyPlan, touchOf } from './parse'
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
import { drawnViews, followDiagram, forgetDetails, hookPane, isDiagramFollowed, leaveDiagram } from './pane'
import { checksBegun, hookPublisher, publishAgain, roleChanged, startPublishing } from './publish'
import { configDir, knownSiblings, readAgents, readSessions } from './sessions'
import { readSettings, saveSetting } from './settings'
import { namedText, summaryText } from './summary'
import { PANE, readGroup, whileShown } from './watch'

/** The group summary's commands: the short name first, the original kept as an alias. */
const SUMMARY_COMMANDS = ['subs', 'sub-sessions'] as const
/** How often the pane's list is read while the pane is shown. */
const REFRESH_MS = 30_000

// Change a tag when that value's fields change: it declines what an
// earlier version stored, which outlives a reload. pane.tsx declares the
// first two and `me` as well: each file has to spell out what it reads.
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

let openedFor: Role = 'none'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const titleFor = (role: Role) =>
  role === 'master' ? 'Sub-sessions' : role === 'sub' ? 'Session group' : 'Sessions'

// ---------- the pane's list, and who this session is ----------

let refreshing: Promise<void> | undefined
let refreshedAt = -Infinity
/** `me` as decided last. Within one event `read` keeps answering with what stood at first. */
let lastMe: Me | undefined

const whoIsThis = async ($: EngineInterface): Promise<Me> => lastMe ?? (await read($, me))

/** Writes who this session is, and answers whether its role changed. */
async function writeMe($: EngineInterface, now: Me): Promise<boolean> {
  const decided = lastMe
  lastMe = now
  const before = [await read($, me), ...(decided === undefined ? [] : [decided])]
  // What was decided meanwhile stands, whichever write lands last.
  if (before.some(was => !same(was, now))) await update($, me, () => lastMe ?? now)

  return before.some(was => was.role !== now.role)
}

const isPaneOn = async ($: EngineInterface) => (await readSettings($)).pane

/** Reads what the pane's list shows. Who asks while it is being read waits for that. */
function refresh($: EngineInterface): Promise<void> {
  refreshing ??= readList($).finally(() => {
    refreshing = undefined
  })

  return refreshing
}

async function readList($: EngineInterface) {
  const now = await $.clock.now()
  refreshedAt = now
  const checksBefore = checksBegun()
  // A role check that began meanwhile knows better, however far this is.
  const isOvertaken = () => checksBegun() !== checksBefore
  const found = await readSessions($, now)
  const was = await whoIsThis($)
  // Right after a /clear the disk does not know this conversation yet, so it
  // names no group: only the role check takes a session out of one.
  if (!isOvertaken() && (found.me.role !== 'none' || was.role === 'none')) {
    if (!same(await read($, sessions), found.views)) await update($, sessions, () => found.views)
    if (!isOvertaken()) await writeMe($, found.me)
  }
  const nextAgents = await readAgents($, now)
  if (!same(await read($, agents), nextAgents)) await update($, agents, () => nextAgents)
  // Read again at the next look.
  if (isOvertaken()) refreshedAt = -Infinity
  else await openOnce($, found.me.role, isOvertaken)
}

let list: { stop: () => void } | undefined

/** Keeps the list fresh while the pane is shown, once, until it is closed or `leaveList`. */
function followList($: EngineInterface) {
  list ??= whileShown(
    $,
    async () => {
      if ((await $.clock.now()) - refreshedAt >= REFRESH_MS) await refresh($)
    },
    () => {
      leaveList()
      forgetDetails($)
    },
    isShown => lookedAt($, isShown),
  )
}

function leaveList() {
  list?.stop()
  list = undefined
}

/**
 * The list and the diagram are each followed while an attached surface draws
 * them. Every look at an open pane chooses again; a closed one has no follower.
 * Off screen all stays as it is, so the pane is the same when the person returns.
 */
async function chooseFollowers($: EngineInterface) {
  const views = await drawnViews($)
  if (views === null || (list === undefined && !isDiagramFollowed())) return
  const { isDiagram, isList } = views
  if (isDiagram) followDiagram($, isShown => lookedAt($, isShown))
  else leaveDiagram($)
  if (isList) followList($)
  else leaveList()
}

/** At each look at an open pane. One that is not shown asks for no setting: it closes once it is shown. */
async function lookedAt($: EngineInterface, isShown: boolean) {
  if (isShown && !(await isPaneOn($))) return closePane($)
  await chooseFollowers($)
}

/** The pane was turned off. If closing fails its followers stay, and the next look tries again. */
async function closePane($: EngineInterface) {
  await $.ui.close({ id: PANE })
  leaveList()
  leaveDiagram($)
  forgetDetails($)
}

/** All following starts here: the first look finds out whether the pane is open, and which view is drawn. */
function followPane($: EngineInterface) {
  leaveList()
  followList($)
}

function openPane($: EngineInterface, role: Role) {
  openedFor = role
  $.ui
    .open({ id: PANE, title: titleFor(role) })
    .then(() => followPane($))
    .catch(() => undefined)
}

const isToOpen = (role: Role) => role !== 'none' && openedFor !== role

/** The pane opens by itself in a master and in a sub-session, once each, unless it is off or the role is old. */
async function openOnce($: EngineInterface, role: Role, isOvertaken: () => boolean) {
  if ((await isPaneOn($)) && !isOvertaken() && isToOpen(role)) openPane($, role)
}

/** After each check of this session's role: the pane, and the note to the model, go by it. */
async function roleChecked($: EngineInterface, now: Me, check: number) {
  if (await writeMe($, now)) {
    // A pane that is shown reads its list again at its next look.
    refreshedAt = -Infinity
    await chooseFollowers($)
  }
  // It opens with its list read.
  if (isToOpen(now.role) && (await isPaneOn($))) await refresh($).catch(() => undefined)
  await openOnce($, now.role, () => checksBegun() !== check)
}

// ---------- /subs ----------

/** The person asks for the pane: it opens with its list read, unless it was turned off meanwhile. */
async function showPane($: EngineInterface) {
  await refresh($).catch(() => undefined)
  const { role } = await whoIsThis($)
  if (await isPaneOn($)) openPane($, role)
}

/** The group as it is now, or outside any group the sessions that the list shows. */
async function groupToTell($: EngineInterface, useFiles: boolean): Promise<Group> {
  const now = await $.clock.now()
  const group = await readGroup($, now, { useFiles })
  if (group.me.role !== 'none') return group
  // Read here, not taken from the list: that can be older.
  const { views } = await readSessions($, now)

  return { ...group, others: views.map(view => ({ ...fromTranscript(view, ''), at: now })) }
}

/** /subs off and /subs on, for every session. Answers what to tell the person. */
async function switchPane($: EngineInterface, word: 'on' | 'off'): Promise<string> {
  try {
    await saveSetting($, 'pane', word === 'on')
  } catch {
    return `The pane could not be turned ${word}: the setting was not saved. Try /subs ${word} again.`
  }
  if (word === 'off') {
    await closePane($).catch(() => undefined)
    return 'The pane is off in every session. Turn it back on with /subs on.'
  }
  publishAgain($)
  await showPane($)

  return 'The pane is on.'
}

/** What /subs answers to the words after it. */
async function answerSubs($: EngineInterface, args: string): Promise<string> {
  const query = args.trim()
  const word = query.toLowerCase()
  if (word === 'on' || word === 'off') return switchPane($, word)
  const isOn = await isPaneOn($)
  if (query !== '') return namedText(await groupToTell($, isOn), query, await $.clock.now())
  if (isOn) await showPane($)
  const text = summaryText(await groupToTell($, isOn))

  return isOn ? text : `${text}\n\nThe pane is off. Turn it on with /subs on.`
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
            ? 'Show what your master-session group is working on, or one session by name; off and on turn the pane off and on'
            : 'Same as /subs: what your master-session group is working on',
        argumentHint: '[name | off | on]',
        // Answers while the session is busy too: a check from the phone mid-turn.
        immediate: true,
      })
    }
    startPublishing($, (now, check) => void roleChecked($, now, check).catch(() => undefined))
    // After a reload, a pane that stayed open.
    followPane($)

    return next(e)
  })

  // /subs (and its longer name /sub-sessions) opens the pane where a surface
  // places one, and always answers the group as text: the mobile app (Remote
  // Control) draws no panes, but shows this. With a name it tells of that session,
  // with `off` or `on` it turns the pane off or on. (/status can't be used: the
  // desktop app handles it itself and never passes it to Claude Code.)
  for (const command of SUMMARY_COMMANDS) {
    // For the person alone: the model's context stays as it was.
    on('command.run', { command }, async ($, e) => ({ text: await answerSubs($, e.args), isTextDisplayOnly: true }))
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

  hookPane(on)
}
