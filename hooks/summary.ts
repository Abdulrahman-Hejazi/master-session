// The group as plain text: the reply of /subs (and /sub-sessions), so the group can be
// checked from any surface, the mobile app included, which draws no panes.
import type { Role, StepStatus, WorkView } from '../types'
import { queuedLabel } from './look'
import { compact } from './parse'

const MAX_FILES = 2
/** Steps from earlier task lists shown per session. */
const MAX_DONE_EARLIER = 5

const MARK: Record<StepStatus, string> = { completed: '✓', in_progress: '▸', pending: '○' }

const cut = (text: string) => (text.length > 140 ? `${text.slice(0, 139)}…` : text)

function progress(view: WorkView): string {
  if (view.percent === null) return 'no task list'
  const pct = `${Math.round(view.percent * 100)}%`

  return view.total > 0 ? `${view.done}/${view.total} steps (${pct})` : pct
}

function block(view: WorkView): string[] {
  const mark = view.role === 'master' ? '★' : '•'
  const queued = view.queued > 0 ? ` · ${queuedLabel(view.queued)}` : ''
  const lines = [`${mark} ${view.title} · ${view.status} · ${progress(view)}${queued}`]
  // Every step of the task list, marked; without one, what it is doing now.
  for (const step of view.steps) lines.push(`   ${MARK[step.status]} ${cut(step.content)}`)
  const isRunningShown = view.steps.some(step => step.status === 'in_progress' && step.content === view.current)
  if (view.current !== '' && !isRunningShown) lines.push(`   ${view.steps.length > 0 ? '·' : '▸'} ${cut(view.current)}`)
  const earlier = view.finished.slice(0, MAX_DONE_EARLIER)
  if (earlier.length > 0) {
    const more = view.finished.length - earlier.length
    lines.push(`   Done earlier${more > 0 ? ` (latest ${earlier.length} of ${view.finished.length})` : ''}:`)
    for (const step of earlier) lines.push(`     ✓ ${cut(step)}`)
  }
  if (view.folders.length > 0) lines.push(`   Folders: ${view.folders.join(', ')}`)
  for (const file of view.files.slice(0, MAX_FILES)) {
    lines.push(`   ${file.action} ${compact(file.path)}`)
  }

  return lines
}

function section(title: string, views: WorkView[], empty: string): string[] {
  return [title, ...(views.length === 0 ? [`   ${empty}`] : views.flatMap(block))]
}

/** The whole group, as /subs replies it. */
export function summaryText(role: Role, sessions: WorkView[], agents: WorkView[]): string {
  const masters = sessions.filter(view => view.role === 'master')
  const rest = role === 'none' ? sessions : sessions.filter(view => view.role !== 'master')
  const working = rest.filter(view => view.isActive).length
  const queued = rest.reduce((sum, view) => sum + view.queued, 0)
  const waiting = queued > 0 ? `, ${queuedLabel(queued)}` : ''
  const parts: string[][] = []

  if (role === 'master') {
    parts.push(section(`Sub-sessions (${rest.length}, ${working} working${waiting})`, rest, 'No sub-sessions yet.'))
  } else if (role === 'sub') {
    parts.push(section('Master', masters, 'Master not found yet.'))
    parts.push(section(`Other sub-sessions (${rest.length})`, rest, 'None in this group.'))
  } else {
    parts.push(
      section(
        `Active sessions, last 30 minutes (${rest.length})`,
        rest,
        'No other session was active.',
      ),
    )
  }
  if (agents.length > 0) {
    parts.push(section(`Subagents of this session (${agents.length})`, agents, ''))
  }

  return parts.map(lines => lines.join('\n')).join('\n\n')
}
