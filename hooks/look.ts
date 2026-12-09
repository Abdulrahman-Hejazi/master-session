// How the pane reads a session's state at a glance: one word, one colour,
// and the order rows are listed in. Pure, so the tests can hold it.
import type { WorkView } from '../types'

export type State = 'working' | 'waiting' | 'quiet' | 'done' | 'failed'

/** The state a row shows, from the status text sessions.ts and agents give. */
export function stateOf(view: WorkView): State {
  const status = view.status
  if (view.isActive || status === 'working' || status === 'running') return 'working'
  if (status === 'completed') return 'done'
  if (status === 'failed' || status === 'killed') return 'failed'
  if (status.startsWith('turn ended')) return view.percent === 1 ? 'done' : 'waiting'

  return 'quiet'
}

/** How long ago, from the status text ("turn ended 5m ago", "quiet 2h"). */
const agoOf = (status: string) => /(\d+[mh])/.exec(status)?.[1] ?? ''

/** The words a row's state is drawn with. */
export function stateLabel(view: WorkView): string {
  const ago = agoOf(view.status)
  switch (stateOf(view)) {
    case 'working':
      return 'Working'
    case 'waiting':
      return ago ? `Waiting · ${ago}` : 'Waiting'
    case 'done':
      return ago ? `Done · ${ago}` : 'Done'
    case 'failed':
      return view.status === 'killed' ? 'Stopped' : 'Failed'
    case 'quiet':
      return ago ? `Quiet · ${ago}` : 'Quiet'
  }
}

/** "1 queued", "3 queued": messages waiting for a busy session. */
export const queuedLabel = (queued: number) => `${queued} queued`

/** Theme colours: colour only where the state asks for attention. */
export const STATE_COLOR: Record<State, 'success' | 'warning' | 'subtle' | 'error'> = {
  working: 'success',
  waiting: 'warning',
  quiet: 'subtle',
  done: 'subtle',
  failed: 'error',
}

const RANK: Record<State, number> = { working: 0, waiting: 1, failed: 2, quiet: 3, done: 4 }

/** Rows that need looking at first: working, then waiting, failed, quiet, done. */
export function byAttention(views: readonly WorkView[]): WorkView[] {
  return views
    .map((view, at) => ({ view, at }))
    .sort((a, b) => RANK[stateOf(a.view)] - RANK[stateOf(b.view)] || a.at - b.at)
    .map(one => one.view)
}

/** One line over the list: counts by state, messages queued, and the group's steps done. */
export function overview(views: readonly WorkView[]): string {
  const counts = new Map<State, number>()
  for (const view of views) counts.set(stateOf(view), (counts.get(stateOf(view)) ?? 0) + 1)
  const parts = (['working', 'waiting', 'failed', 'quiet', 'done'] as const)
    .filter(state => counts.has(state))
    .map(state => `${counts.get(state)} ${state}`)
  const queued = views.reduce((sum, view) => sum + view.queued, 0)
  if (queued > 0) parts.push(queuedLabel(queued))
  const done = views.reduce((sum, view) => sum + view.done, 0)
  const total = views.reduce((sum, view) => sum + view.total, 0)
  if (total > 0) parts.push(`${done}/${total} steps`)

  return parts.join(' · ')
}
