// The group as plain text: the reply of /subs (and /sub-sessions), so the group can be
// checked from any surface, the mobile app included, which draws no panes.
import type { Group, LiveState, LiveStatus } from '../types'
import { isAgent } from './crew-view'
import { shorten } from './diagram'
import { queuedIn, settle, stateText } from './live'
import { STEP_MARK, agentText, contextText, earlierText, fitPath, queuedLabel } from './look'
import { foldersOf, progressOf, stepsOf } from './parse'

/** A name in the summary, and what a session is doing. */
const MAX_TEXT = 40
/** A line of one session's details. */
const MAX_LINE = 80
const MAX_PATH = 60

const MARK: Record<LiveState, string> = { waiting: '!', working: '▸', idle: '•' }
const MASTER_MARK = '★'
/** What needs the person first. */
const ORDER = ['waiting', 'working', 'idle'] as const

/** Text from another session, on one line. A bidirectional control would turn the rest of it around. */
const flat = (text: string) =>
  text
    .replace(/\p{Bidi_Control}/gu, '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()

/**
 * The answer is drawn as markdown: this makes another session's text show as it
 * was written, an entity such as `&lt;` included. It goes over the text once it
 * is cut, so that no escape is split.
 */
const escaped = (text: string) => text.replace(/[\\`*_~[\]<]|&(?=#?\w+;)/g, '\\$&')

const shown = (text: string, max: number) => escaped(shorten(flat(text), max))

/** Two spaces keep a line break that markdown would otherwise take for a space. */
const block = (lines: string[]) => lines.join('  \n')

const nameOf = (status: LiveStatus) => flat(status.title) || 'Untitled'
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)
const queuedPart = (status: LiveStatus) => {
  const queued = queuedIn(status)

  return queued > 0 ? ` · ${queuedLabel(queued)}` : ''
}

/** Why it waits, or the step it is on. */
function doing(status: LiveStatus): string {
  if (status.state === 'waiting') return lowerFirst(stateText(status))

  return flat(progressOf(status.steps, status.state === 'idle').current) || status.state
}

function lineOf(mark: string, status: LiveStatus): string {
  const { done, total } = progressOf(status.steps, status.state === 'idle')
  const steps = total > 0 ? ` ${done}/${total}` : ''

  return `${mark} ${shown(nameOf(status), MAX_TEXT)}${steps}: ${shown(doing(status), MAX_TEXT)}${queuedPart(status)}`
}

function idleName(status: LiveStatus): string {
  const queued = queuedIn(status)

  return `${shown(nameOf(status), MAX_TEXT)}${queued > 0 ? ` (${queuedLabel(queued)})` : ''}`
}

/** The master above this session, if it has one: a sub-session that started others stands in the middle itself. */
function masterAbove({ me, center, others }: Group): LiveStatus | undefined {
  if (me.role === 'sub') return center ?? undefined

  return others.find(one => one.appId !== '' && one.appId === center?.startedIn)
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** Who is around: "2 sessions", in master agent "2 agents, 1 session". */
function whoText({ crew, others }: Group): string {
  const agents = others.filter(isAgent).length
  const sessions = others.length - agents
  if (crew === undefined) return counted(others.length, 'session')

  return [
    agents === 0 ? 'No agents yet' : counted(agents, 'agent'),
    ...(sessions > 0 ? [counted(sessions, 'session')] : []),
  ].join(', ')
}

/** What /subs says when nobody is around. */
function nobodyText({ me, crew }: Group): string {
  if (crew !== undefined) return 'No agents yet.'

  return me.role === 'none' ? 'No other session was active in the last 30 minutes.' : 'No sub-sessions yet.'
}

/** The whole group, as /subs replies it. It counts the sessions the diagram counts. */
export function summaryText(group: Group): string {
  const { others } = group
  const master = masterAbove(group)
  const count = (state: LiveState) => others.filter(one => one.state === state).length
  const counts = ORDER.filter(state => count(state) > 0).map(state => `${count(state)} ${state}`)

  const rest = others.filter(one => one !== master)
  const busy = [
    ...(master ? [lineOf(MASTER_MARK, master)] : []),
    ...ORDER.filter(state => state !== 'idle').flatMap(state =>
      rest.filter(one => one.state === state).map(one => lineOf(MARK[state], one)),
    ),
  ]
  const idle = rest.filter(one => one.state === 'idle').map(idleName)

  return [
    others.length === 0 ? nobodyText(group) : `${whoText(group)}: ${counts.join(', ')}`,
    ...(busy.length > 0 ? [block(busy)] : []),
    ...(idle.length > 0 ? [`Idle: ${idle.join(', ')}`] : []),
  ].join('\n\n')
}

/** One session, as the pane's details show it: what is not known is left out. */
export function detailText(status: LiveStatus, now: number): string {
  const current = settle(status, now)
  const { role, state, why, cwd, finished, files, agents, context, report } = current
  const isOver = state === 'idle'
  const { done, total } = progressOf(current.steps, isOver)
  // The state's text would say the queue alone.
  const said = why === null && queuedIn(current) > 0 ? state : lowerFirst(stateText(current))
  const line = (text: string) => shown(text, MAX_LINE)
  const whole = (text: string) => escaped(flat(text))

  const sections = [
    [
      `${role === 'master' ? MASTER_MARK : MARK[state]} ${line(nameOf(current))}: ${said}${queuedPart(current)}`,
      ...(cwd === '' ? [] : [`Folder: ${whole(fitPath(cwd.replace(/\\/g, '/'), MAX_PATH))}`]),
    ],
    [
      total > 0 ? `Tasks: ${done} of ${total} done` : 'No task list yet',
      ...stepsOf(current.steps, isOver).map(step => `${STEP_MARK[step.status]} ${line(step.content)}`),
      ...(finished.length > 0 ? [whole(earlierText(finished))] : []),
    ],
    files.length === 0
      ? []
      : [
          `Files: in ${whole(foldersOf(files, cwd).join(', '))}`,
          ...files.map(one => `• ${whole(`${one.action} ${fitPath(one.path, MAX_PATH)}`)}`),
        ],
    agents.length === 0
      ? []
      : ['Subagents:', ...agents.map(one => `• ${line(one.title)}: ${whole(lowerFirst(agentText(one)))}`)],
    report === undefined ? [] : [`Handover file: ${whole(fitPath(report, MAX_PATH))}`],
    context === null ? [] : [`Context: ${contextText(context)}`],
  ]

  return sections
    .filter(lines => lines.length > 0)
    .map(block)
    .join('\n\n')
}

/** The sessions of a name, in any case: a whole name goes before a part of one. */
export function findByName({ center, others }: Group, query: string): LiveStatus[] {
  const wanted = flat(query).toLowerCase()
  const all = center ? [center, ...others] : others
  const named = (is: (name: string) => boolean) => all.filter(one => is(nameOf(one).toLowerCase()))
  const exact = named(name => name === wanted)

  return exact.length > 0 ? exact : named(name => name.includes(wanted))
}

/** What /subs replies to a name. */
export function namedText(group: Group, query: string, now: number): string {
  const found = findByName(group, query)
  const [only] = found
  const asked = shown(query, MAX_LINE)
  if (only === undefined) {
    return group.crew ? `No agent or session called "${asked}" here.` : `No session called "${asked}" in this group.`
  }
  if (found.length === 1) return detailText(only, now)

  return `${found.length} ${group.crew ? '' : 'sessions '}match "${asked}": ${found.map(one => shown(nameOf(one), MAX_LINE)).join(', ')}`
}
