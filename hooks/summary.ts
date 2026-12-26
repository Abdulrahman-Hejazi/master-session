// The group as plain text: the reply of /subs (and /sub-sessions), so the group can be
// checked from any surface, the mobile app included, which draws no panes.
import type { Group, LiveState, LiveStatus } from '../types'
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

/**
 * Text from another session, on one line. The answer is drawn as markdown: a
 * tag in it would vanish or break the line, and a lone backtick would join the
 * lines up to the next one.
 */
const flat = (text: string) =>
  text
    .replace(/<(?=[a-z/!?])/gi, '‹')
    .replace(/`/g, "'")
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()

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

  return `${mark} ${shorten(nameOf(status), MAX_TEXT)}${steps}: ${shorten(doing(status), MAX_TEXT)}${queuedPart(status)}`
}

function idleName(status: LiveStatus): string {
  const queued = queuedIn(status)

  return `${shorten(nameOf(status), MAX_TEXT)}${queued > 0 ? ` (${queuedLabel(queued)})` : ''}`
}

/** The master above this session, if it has one: a sub-session that started others stands in the middle itself. */
function masterAbove({ me, center, others }: Group): LiveStatus | undefined {
  if (me.role === 'sub') return center ?? undefined

  return others.find(one => one.appId !== '' && one.appId === center?.startedIn)
}

/** The whole group, as /subs replies it. It counts the sessions the diagram counts. */
export function summaryText(group: Group): string {
  const { me, others } = group
  const master = masterAbove(group)
  const count = (state: LiveState) => others.filter(one => one.state === state).length
  const counts = ORDER.filter(state => count(state) > 0).map(state => `${count(state)} ${state}`)
  const nobody = me.role === 'none' ? 'No other session was active in the last 30 minutes.' : 'No sub-sessions yet.'
  const total = `${others.length} ${others.length === 1 ? 'session' : 'sessions'}: ${counts.join(', ')}`

  const rest = others.filter(one => one !== master)
  const busy = [
    ...(master ? [lineOf(MASTER_MARK, master)] : []),
    ...ORDER.filter(state => state !== 'idle').flatMap(state =>
      rest.filter(one => one.state === state).map(one => lineOf(MARK[state], one)),
    ),
  ]
  const idle = rest.filter(one => one.state === 'idle').map(idleName)

  return [
    others.length === 0 ? nobody : total,
    ...(busy.length > 0 ? [busy.join('\n')] : []),
    ...(idle.length > 0 ? [`Idle: ${idle.join(', ')}`] : []),
  ].join('\n\n')
}

/** One session, as the pane's details show it: what is not known is left out. */
export function detailText(status: LiveStatus, now: number): string {
  const current = settle(status, now)
  const { role, state, why, cwd, finished, files, agents, context } = current
  const isOver = state === 'idle'
  const { done, total } = progressOf(current.steps, isOver)
  // The state's text would say the queue alone.
  const said = why === null && queuedIn(current) > 0 ? state : lowerFirst(stateText(current))
  const line = (text: string) => shorten(flat(text), MAX_LINE)

  const sections = [
    [
      `${role === 'master' ? MASTER_MARK : MARK[state]} ${line(nameOf(current))}: ${said}${queuedPart(current)}`,
      ...(cwd === '' ? [] : [`Folder: ${flat(fitPath(cwd.replace(/\\/g, '/'), MAX_PATH))}`]),
    ],
    [
      total > 0 ? `Tasks: ${done} of ${total} done` : 'No task list yet',
      ...stepsOf(current.steps, isOver).map(step => `${STEP_MARK[step.status]} ${line(step.content)}`),
      ...(finished.length > 0 ? [flat(earlierText(finished))] : []),
    ],
    files.length === 0
      ? []
      : [
          `Files: in ${flat(foldersOf(files, cwd).join(', '))}`,
          ...files.map(one => `• ${flat(`${one.action} ${fitPath(one.path, MAX_PATH)}`)}`),
        ],
    agents.length === 0
      ? []
      : ['Subagents:', ...agents.map(one => `• ${line(one.title)}: ${flat(lowerFirst(agentText(one)))}`)],
    context === null ? [] : [`Context: ${contextText(context)}`],
  ]

  return sections
    .filter(lines => lines.length > 0)
    .map(lines => lines.join('\n'))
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
  const asked = shorten(flat(query), MAX_LINE)
  if (only === undefined) return `No session called "${asked}" in this group.`
  if (found.length === 1) return detailText(only, now)

  return `${found.length} sessions match "${asked}": ${found.map(one => shorten(nameOf(one), MAX_LINE)).join(', ')}`
}
