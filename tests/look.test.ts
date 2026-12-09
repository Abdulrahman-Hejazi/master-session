import { expect, test } from 'claude-code/testing'

import { byAttention, overview, stateLabel, stateOf } from '../hooks/look'
import type { WorkView } from '../types'

const view = (over: Partial<WorkView>): WorkView => ({
  id: 'a',
  kind: 'session',
  role: 'sub',
  title: 'A',
  cwd: '',
  status: 'working',
  isActive: true,
  done: 1,
  total: 4,
  percent: 0.25,
  current: '',
  steps: [],
  finished: [],
  queued: 0,
  folders: [],
  files: [],
  ...over,
})

test('states read from the status text', () => {
  expect(stateOf(view({}))).toBe('working')
  const waiting = view({ isActive: false, status: 'turn ended 5m ago' })
  expect(stateOf(waiting)).toBe('waiting')
  expect(stateLabel(waiting)).toBe('Waiting · 5m')
  expect(stateOf(view({ isActive: false, status: 'turn ended 1h ago', percent: 1 }))).toBe('done')
  expect(stateLabel(view({ isActive: false, status: 'quiet 12m' }))).toBe('Quiet · 12m')
  expect(stateOf(view({ isActive: false, status: 'failed', kind: 'agent' }))).toBe('failed')
})

test('rows needing attention come first, and the overview counts them', () => {
  const quiet = view({ id: 'q', isActive: false, status: 'quiet 3h', done: 2, total: 2 })
  const waiting = view({ id: 'w', isActive: false, status: 'turn ended 2m ago', done: 0, total: 3 })
  const working = view({ id: 'k' })
  expect(byAttention([quiet, waiting, working]).map(one => one.id)).toEqual(['k', 'w', 'q'])
  expect(overview([quiet, waiting, working])).toBe('1 working · 1 waiting · 1 quiet · 3/9 steps')
})

test('the overview counts queued messages across the group', () => {
  expect(overview([view({ queued: 2 }), view({ id: 'b', queued: 1 })])).toBe('2 working · 3 queued · 2/8 steps')
})
