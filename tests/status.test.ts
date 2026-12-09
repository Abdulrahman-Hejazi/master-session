import { expect, test } from 'claude-code/testing'

import type { WorkView } from '../types'

const SESSION: WorkView = {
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
  folders: [],
  files: [],
}

// The desktop app handles /status itself, so the plugin leaves it alone: the
// group's summary is /subs.
test('/status is left as it is, even in a master', async ($, on) => {
  on('state.get', (_, e, next) => {
    if (e.key === 'sessions') return { value: { value: { shape: 'sessions-4', value: [SESSION] }, version: 1 } }
    if (e.key === 'me') {
      return { value: { value: { shape: 'me-1', value: { role: 'master', groups: [] } }, version: 1 } }
    }
    return next(e)
  })
  // Stands for Claude Code's own /status.
  on('command.run', () => ({ text: 'Version: 2.1.334' }))

  const ran = await $.command.run({ command: 'status', args: '' } as Parameters<typeof $.command.run>[0])

  expect(ran.text).toBe('Version: 2.1.334')
})
