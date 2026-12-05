// The group as plain text: the reply of /subs (and /sub-sessions), so the group can be
// checked from any surface, the mobile app included, which draws no panes.
import type { Role, WorkView } from '../types'
import { compact } from './parse'

const MAX_FILES = 2

function progress(view: WorkView): string {
  if (view.percent === null) return 'no task list'
  const pct = `${Math.round(view.percent * 100)}%`

  return view.total > 0 ? `${view.done}/${view.total} steps (${pct})` : pct
}

function block(view: WorkView): string[] {
  const mark = view.role === 'master' ? '★' : '•'
  const lines = [`${mark} ${view.title} · ${view.status} · ${progress(view)}`]
  if (view.current !== '') {
    const step = view.current.length > 140 ? `${view.current.slice(0, 139)}…` : view.current
    lines.push(`   ▸ ${step}`)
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
  const parts: string[][] = []

  if (role === 'master') {
    parts.push(section(`Sub-sessions (${rest.length}, ${working} working)`, rest, 'No sub-sessions yet.'))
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
