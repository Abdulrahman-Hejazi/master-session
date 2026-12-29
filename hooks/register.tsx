// master-session: the companion mod of the master-session skill.
//
// In a session registered as the master it is also the guard: it blocks code
// edits, code reading, git, and acting (not looking) with glab/gh (guard.ts).
//
// In a session in the master agent mode it holds that master, and the agents it
// starts, to their own jobs instead (crew-guard.ts, crew.ts). A session is in
// one of the two modes at a time.
//
// In a master session and in each of its sub-sessions, the CLI's left out, it keeps a pane open
// that shows the group's sessions (and this session's own subagents): what
// each is doing, the folders and files it touches now, and how far through
// its task list it is. In master agent the pane shows this session's agents
// around it in the same way (crew-view.ts). In a sub-session it also asks the
// model to keep its task list current, since that list is what the master's
// pane measures.
//
// Roles come from the transcripts on disk:
//   sub-session  its first prompt is the app's brief, naming the group's
//                shared notes folder (side-session-notes/local_<group>)
//   master       registered (the skill's command, or the skill's step 0 echo), or a session
//                that started sub-sessions (its transcript holds start_session)
// A master's groups are the notes folders its transcript mentions.
import { atom, read, update } from 'claude-code'
import type { CommandRunResult, EngineInterface, PromptComposeInput, Register } from 'claude-code'

import type { AgentMode, AgentWork, Me, Role } from '../types'
import { hookCrew, letGo, memberOf, members } from './crew'
import { AGENT_TOOLS, MODE_REASON, agentVerdict, masterVerdict, type MasterAt } from './crew-guard'
import { MODE_TOLD, askMode, crewMode, modeNow, renewCrewMode, setCrewMode } from './crew-mode'
import { MODE_NAMES } from './crew-view'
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
import { checksBegun, hookPublisher, roleChanged, startPublishing } from './publish'
import { configDir, findMe, knownSiblings, readAgents, readSessions, workOf } from './sessions'
import { readSettings } from './settings'
import { answerSubs, isInCli } from './subs'
import { PANE, whileShown } from './watch'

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

/** What the pane shows: a session in master agent has a view of its own, whatever its role. */
type View = Role | 'crew'
const viewOf = ({ role, isCrew }: Me): View => (isCrew ? 'crew' : role)

let openedFor: Role = 'none'
let isOpenedForCrew = false

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const TITLES: Record<View, string> = {
  crew: 'Master agent',
  master: 'Sub-sessions',
  sub: 'Session group',
  none: 'Sessions',
}

// ---------- the pane's list, and who this session is ----------

let refreshing: Promise<void> | undefined
let refreshedAt = -Infinity
/** `me` as decided last. Within one event `read` keeps answering with what stood at first. */
let lastMe: Me | undefined

const whoIsThis = async ($: EngineInterface): Promise<Me> => lastMe ?? (await read($, me))

/** Who this session is, with whether it is in master agent. */
async function withMode($: EngineInterface, now: Me, isFresh = false): Promise<Me> {
  return (await modeNow($, isFresh)) === null ? now : { ...now, isCrew: true }
}

/** Writes who this session is, and answers whether its view changed. */
async function writeMe($: EngineInterface, now: Me): Promise<boolean> {
  const decided = lastMe
  lastMe = now
  const before = [await read($, me), ...(decided === undefined ? [] : [decided])]
  // What was decided meanwhile stands, whichever write lands last.
  if (before.some(was => !same(was, now))) await update($, me, () => lastMe ?? now)

  return before.some(was => viewOf(was) !== viewOf(now))
}

/** Whether the pane may be open here: it is turned on, and this is not the CLI. */
const isPaneAllowed = async ($: EngineInterface) => !(await isInCli($)) && (await readSettings($)).pane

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
  const foundMe = await withMode($, found.me, true)
  const was = await whoIsThis($)
  // Right after a /clear the disk does not know this conversation yet, so it
  // names no group: only the role check takes a session out of one.
  if (!isOvertaken() && (found.me.role !== 'none' || was.role === 'none')) {
    if (!same(await read($, sessions), found.views)) await update($, sessions, () => found.views)
    if (!isOvertaken()) await writeMe($, foundMe)
  }
  const nextAgents = await readAgents($, now)
  if (!same(await read($, agents), nextAgents)) await update($, agents, () => nextAgents)
  // Read again at the next look.
  if (isOvertaken()) refreshedAt = -Infinity
  else await openOnce($, viewOf(foundMe), isOvertaken)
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
  if (isShown && !(await isPaneAllowed($))) return closePane($)
  await chooseFollowers($)
}

/** The pane was turned off, or stayed open in the CLI. If closing fails its followers stay, and the next look tries again. */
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

function openPane($: EngineInterface, view: View) {
  if (view === 'crew') isOpenedForCrew = true
  else openedFor = view
  $.ui
    .open({ id: PANE, title: TITLES[view] })
    .then(() => followPane($))
    .catch(() => undefined)
}

/** Until endCrewPane has seen to the pane that opened for master agent, none opens for a role. */
const isToOpen = (view: View) => !isOpenedForCrew && view !== 'none' && openedFor !== view

/** The pane opens by itself for each view but 'none', once each, unless it may not or the view is old. */
async function openOnce($: EngineInterface, view: View, isOvertaken: () => boolean) {
  if ((await isPaneAllowed($)) && !isOvertaken() && isToOpen(view)) openPane($, view)
}

/**
 * Once master agent is off: a pane that is open goes on as what it is now, one
 * that was closed stays closed, and the next time the mode is on it opens again.
 */
async function endCrewPane($: EngineInterface, view: Role) {
  isOpenedForCrew = false
  openedFor = view
  if (!(await $.ui.panes()).some(pane => pane.id === PANE)) return
  await refresh($).catch(() => undefined)
  // It may have been turned on again meanwhile.
  if (viewOf(await whoIsThis($)) === view) openPane($, view)
}

/** The newest role check that was heard. */
let heard = 0

/** After each check of this session's role: the pane, and the note to the model, go by it. */
async function roleChecked($: EngineInterface, checked: Me, check: number) {
  const now = await withMode($, checked)
  if (check < heard) return
  heard = check
  const view = viewOf(now)
  if (await writeMe($, now)) {
    // A pane that is shown reads its list again at its next look.
    refreshedAt = -Infinity
    await chooseFollowers($)
  }
  if (isOpenedForCrew && view !== 'crew') await endCrewPane($, now.role)
  // It opens with its list read.
  if (isToOpen(view) && (await isPaneAllowed($))) await refresh($).catch(() => undefined)
  await openOnce($, view, () => checksBegun() !== check)
}

/** The person asks for the pane: it opens with its list read, unless it was turned off meanwhile. */
async function showPane($: EngineInterface) {
  if (await isInCli($)) return
  await refresh($).catch(() => undefined)
  const view = viewOf(await whoIsThis($))
  if (await isPaneAllowed($)) openPane($, view)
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

// ---------- master agent: the mode ----------

const MODE_CHANGED: Record<AgentMode, string> = {
  keep: 'Agents now stay and remember their work until the session ends.',
  task: 'Each agent now does one task and is gone. Waiting agents were let go; those at work finish first.',
}

const CREW_STILL_ON = 'Could not update ~/.claude/master-agents.txt, so master agent is still on.'

/** After the choice was saved. A waiting agent that can't be marked is still refused more work, by the mode. */
async function modeChosen($: EngineInterface, mode: AgentMode) {
  if (mode === 'task') await letGo($).catch(() => undefined)
  roleChanged($)
}

async function chooseMode($: EngineInterface): Promise<AgentMode | null> {
  const chosen = await askMode($)
  if (chosen) await modeChosen($, chosen)

  return chosen
}

/** Turns master agent on, in place of master session. How agents work stays as it was chosen, if it was. */
async function enterCrew($: EngineInterface) {
  if (!(await crewMode($))) await setCrewMode($, 'ask')
  // If this fails the session is on both lists, and master agent holds.
  await setMaster($, false).catch(() => undefined)
  roleChanged($)
}

/** Turns master agent off, and answers whether it was on. Agents at work go on within their limits; those that wait are let go. */
async function leaveCrew($: EngineInterface): Promise<boolean> {
  if (!(await crewMode($))) return false
  await setCrewMode($, null)
  await letGo($).catch(() => undefined)
  roleChanged($)

  return true
}

/** The answer to a command, with what the model is to know besides. */
const withContext = (ran: CommandRunResult, ...told: string[]): CommandRunResult =>
  told.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...told] }

/** What /agent-mode answers, after it has done what it was asked, and the mode when that changed it. */
async function answerAgentMode($: EngineInterface, args: string): Promise<{ text: string; changed?: AgentMode }> {
  const mode = await crewMode($)
  if (!mode) return { text: "Master agent isn't on here. Turn it on with /master-session:master-agent." }
  const changedTo = (chosen: AgentMode) => ({
    text: MODE_CHANGED[chosen],
    ...(chosen === mode ? {} : { changed: chosen }),
  })
  const word = args.trim().toLowerCase()
  if (word === 'keep' || word === 'task') {
    await setCrewMode($, word)
    await modeChosen($, word)
    return changedTo(word)
  }
  if (word !== '') return { text: 'Use /agent-mode keep or /agent-mode task.' }
  const chosen = await chooseMode($)
  if (chosen) return changedTo(chosen)

  return {
    text:
      mode === 'ask'
        ? 'Nothing chosen yet. The box comes again before the next agent starts.'
        : `Nothing changed: agents work "${MODE_NAMES[mode]}".`,
  }
}

// ---------- master agent: the guard ----------

const MESSAGE_TOOLS = new Set(['SendMessage', 'mcp__ccd_session_mgmt__send_message'])

/** Why the master may not make this call, or null. Its own master is looked up only for a message to nobody else. */
async function masterReason($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<string | null> {
  const [{ cwd, home }, all] = await Promise.all([guardFolders($), members($)])
  const agents = all.flatMap(({ id, address }) => (address === '' ? [id] : [id, address]))
  const at: MasterAt = { cwd, home, ownMaster: null, agents }
  const deny = masterVerdict(tool, args, at)
  if (deny === null || !MESSAGE_TOOLS.has(tool)) return deny
  const { startedIn } = await findMe($, await $.clock.now())

  return masterVerdict(tool, args, { ...at, ownMaster: startedIn ?? null })
}

/**
 * Whether a call falls under master agent, and why it is refused there. The
 * mode's agents keep their limits when it is off, so their calls always do.
 */
async function judgeCrew($: EngineInterface, tool: string, args: Record<string, unknown>, agentId?: string) {
  const mode = await crewMode($).catch(() => null)
  // With the mode off, agents are looked up only where it has been on.
  const isLookedUp = agentId !== undefined && (mode !== null || (await members($)).length > 0)
  const agent = isLookedUp ? await memberOf($, agentId) : null
  if (!mode && !agent) return { isCrew: false, deny: null }
  if (SHELL_TOOLS.has(tool) && String(args.command).trim() === REGISTER_CMD) return { isCrew: true, deny: MODE_REASON }
  if (agentId === undefined) return { isCrew: true, deny: await masterReason($, tool, args) }
  // Another type of agent, such as one that was at work already when the mode was turned on.
  if (!agent) return { isCrew: true, deny: null }
  const { cwd, home } = await guardFolders($)
  const { folder, report } = agent.member ?? { folder: cwd, report: '' }

  return { isCrew: true, deny: agentVerdict(agent.type, tool, args, { cwd, home, folder, report }) }
}

// ---------- the notes to the model ----------

/** The same whatever the user chose: a conversation that has begun isn't sent another one. */
const CREW_NOTE = [
  '# Master agent',
  'This session is in master agent mode. Follow the master-agent skill: load it with the Skill tool now',
  'if it is not loaded yet. You plan, hand out work and answer the user; you open and edit only .md files',
  'and run no command. The conversation says how agents work here, and when that changes or the mode ends:',
  'the newest message about it holds.',
].join('\n')
const CREW_ENDED = 'Master agent is off in this session now. The note about it in the system prompt no longer holds.'
const MASTER_BACK =
  'Master session is on in its place. A note about master session in the system prompt holds, whatever was said before.'
const MASTER_REPLACED =
  'Master agent is on in place of master session. The note about master session in the system prompt no longer holds.'

/**
 * Whether a prompt can be an agent's: nothing in the event says so outright. A
 * teammate is given its lead's prompt, and an agent of ours has no tool to start others.
 */
const isForAgent = ({ tools, traits }: PromptComposeInput) =>
  traits.includes('teammate') || (tools.length > 0 && !tools.some(tool => AGENT_TOOLS.has(tool)))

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
    await $.command.register({
      name: 'agent-mode',
      description: 'In master agent, choose how agents work: keep them until the session ends, or one task each',
      argumentHint: '[keep | task]',
      immediate: true,
    })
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
    on('command.run', { command }, async ($, e) => {
      const pane = { show: () => showPane($), close: () => closePane($) }

      return { text: await answerSubs($, e.args, pane), isTextDisplayOnly: true }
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
      // Left first, so that the session is never on both lists.
      const isInCrew = (await crewMode($).catch(() => null)) !== null
      if (isInCrew) {
        const isLeft = await leaveCrew($).then(
          () => true,
          () => false,
        )
        if (!isLeft) return { text: CREW_STILL_ON }
      }
      const isMaster = await setMaster($, true).then(
        () => true,
        () => false,
      )
      if (!isInCrew) return next(e)

      return withContext(await next(e), CREW_ENDED, ...(isMaster ? [MASTER_BACK] : []))
    })
  }

  // Master agent's command turns that mode on, asks how agents work and runs its
  // skill; with `off` it turns the mode off and runs nothing. It has the two
  // names that the command above has, for the same reason.
  for (const command of ['master-session:master-agent', 'master-agent']) {
    on('command.run', { command }, async ($, e, next) => {
      if (/^off\b/i.test(e.args.trim())) {
        const wasOn = await leaveCrew($).catch(() => null)
        if (wasOn === null) return { text: CREW_STILL_ON }
        const text = 'Master agent is off here. Agents still at work finish their task within their limits.'
        return withContext({ text }, ...(wasOn ? [CREW_ENDED] : []))
      }
      const wasMaster = await isRegistered($).catch(() => false)
      const isOn = await enterCrew($).then(
        () => true,
        () => false,
      )
      // Without the mode nothing would hold the skill's master to its job.
      if (!isOn) return { text: 'Could not update ~/.claude/master-agents.txt, so master agent is not on here.' }
      // Without an answer the box comes again before the first agent.
      await chooseMode($).catch(() => undefined)
      const ran = await next(e)
      const mode = await modeNow($).catch(() => null)

      return withContext(ran, ...(wasMaster ? [MASTER_REPLACED] : []), ...(mode ? [MODE_TOLD[mode]] : []))
    })
  }

  // Its text is for the person. The model hands out work by the mode, so it is told of a change.
  on('command.run', { command: 'agent-mode' }, async ($, e) => {
    const { text, changed } = await answerAgentMode($, e.args).catch(() => ({
      text: 'Could not update ~/.claude/master-agents.txt, so nothing changed.',
      changed: undefined,
    }))

    return withContext({ text, isTextDisplayOnly: true }, ...(changed ? [MODE_TOLD[changed]] : []))
  })

  // A registered master is told to follow the skill (the skill triggers only
  // there); a sub-session is asked to keep the task list the master reads. On
  // both modes' lists master agent holds, so only its note is added.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const mode = await crewMode($).catch(() => null)
    if (mode) {
      if (isForAgent(e)) return composed
      await renewCrewMode($).catch(() => undefined)
      const { role } = await read($, me)
      return {
        sections: [
          ...composed.sections,
          { id: 'master-session:agents', text: CREW_NOTE, scope: 'session' },
          ...(role === 'sub'
            ? [{ id: 'master-session:sub-session', text: SUB_SESSION_NOTE, scope: 'session' } as const]
            : []),
        ],
      }
    }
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
  // blocks a tool call. Master agent's rules come first, and what falls under them
  // is none of master session's: its guard would stop an implementer.
  on('tool.call', async ($, e, next) => {
    const args = e as unknown as Record<string, unknown>
    const crew = await judgeCrew($, e.tool, args, e.agentId).catch(() => ({ isCrew: false, deny: null }))
    if (crew.deny !== null) return { deny: crew.deny }
    try {
      const command = SHELL_TOOLS.has(e.tool) && typeof args.command === 'string' ? args.command.trim() : ''
      if (command === REGISTER_CMD) {
        await setMaster($, true)
        return next(e)
      }
      if (!crew.isCrew && (await isRegistered($))) {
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
            const was = workOf(all, agentId)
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

  // Master agent's agents, from brief to handover file. Beneath the guard as well.
  hookCrew(on)

  hookPane(on)
}
