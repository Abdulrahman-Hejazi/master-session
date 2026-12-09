import { expect, test } from 'claude-code/testing'

import type { WorkView } from '../types'

import { summaryText } from '../hooks/summary'

const GROUP = 'local_00000000-0000-4000-8000-000000000001'

const view = (over: Partial<WorkView>): WorkView => ({
  id: 'abc',
  kind: 'session',
  role: 'sub',
  title: 'billing-api',
  cwd: 'D:/code/shop',
  status: 'working',
  isActive: true,
  done: 5,
  total: 7,
  percent: 5 / 7,
  current: 'Add invoice export',
  steps: [],
  finished: [],
  queued: 0,
  folders: ['scripts', 'level_shots'],
  files: [
    { path: 'scripts/refunds.ts', action: 'write', at: 2 },
    { path: 'scripts/crystal.gd', action: 'edit', at: 1 },
    { path: 'old.gd', action: 'read', at: 0 },
  ],
  ...over,
})

test('the text summary lists each sub-session with progress, step, folders and latest files', async () => {
  const text = summaryText('master', [view({}), view({ id: 'b', title: 'The Tester', isActive: false, status: 'quiet 1h', done: 4, total: 6, percent: 4 / 6, current: '', folders: [], files: [] })], [])

  expect(text).toBe(
    [
      'Sub-sessions (2, 1 working)',
      '• billing-api · working · 5/7 steps (71%)',
      '   ▸ Add invoice export',
      '   Folders: scripts, level_shots',
      '   write scripts/refunds.ts',
      '   edit scripts/crystal.gd',
      '• The Tester · quiet 1h · 4/6 steps (67%)',
    ].join('\n'),
  )
})

test('in a sub-session the summary puts the master first', async () => {
  const text = summaryText(
    'sub',
    [view({ id: 'm', role: 'master', title: 'platform master', percent: null, current: '', folders: [], files: [] })],
    [],
  )

  expect(text.split('\n').slice(0, 2)).toEqual(['Master', '★ platform master · working · no task list'])
  expect(text).toContain('Other sub-sessions (0)\n   None in this group.')
})

for (const command of ['subs', 'sub-sessions']) test(`/${command} answers the group as text, for the person alone, where no pane is placed`, async ($, on) => {
  on('state.get', (_, e, next) => {
    if (e.key === 'sessions') {
      return { value: { value: { shape: 'sessions-4', value: [view({})] }, version: 1 } }
    }
    if (e.key === 'me') {
      return { value: { value: { shape: 'me-1', value: { role: 'master', groups: [GROUP] } }, version: 1 } }
    }
    return next(e)
  })
  // The mobile app places no panes.
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'no surface places panes' } }))

  const ran = await $.command.run({ command, args: '' } as Parameters<
    typeof $.command.run
  >[0])

  expect(ran.text?.split('\n')[0]).toBe('Sub-sessions (1, 1 working)')
  expect(ran.text).toContain('• billing-api · working · 5/7 steps (71%)')
})

test('the summary lists every step of the task list, marked, and what was done earlier', async () => {
  const text = summaryText('master', [
    view({
      steps: [
        { content: 'Read the spec', status: 'completed' },
        { content: 'Add invoice export', status: 'in_progress' },
        { content: 'Run the tests', status: 'pending' },
      ],
      done: 1,
      total: 3,
      percent: 1 / 3,
      finished: ['Fix login bug', 'Add audit log', 'a', 'b', 'c', 'd'],
      folders: [],
      files: [],
    }),
  ], [])

  expect(text.split('\n')).toEqual([
    'Sub-sessions (1, 1 working)',
    '• billing-api · working · 1/3 steps (33%)',
    '   ✓ Read the spec',
    '   ▸ Add invoice export',
    '   ○ Run the tests',
    '   Done earlier (latest 5 of 6):',
    '     ✓ Fix login bug',
    '     ✓ Add audit log',
    '     ✓ a',
    '     ✓ b',
    '     ✓ c',
  ])
})

test('queued messages show on the session and in the group count', async () => {
  const text = summaryText('master', [view({ queued: 2, folders: [], files: [], current: '' }), view({ id: 'b', title: 'docs', queued: 1, folders: [], files: [], current: '' })], [])

  expect(text.split('\n').filter(line => !line.startsWith('   '))).toEqual([
    'Sub-sessions (2, 2 working, 3 queued)',
    '• billing-api · working · 5/7 steps (71%) · 2 queued',
    '• docs · working · 5/7 steps (71%) · 1 queued',
  ])
})
