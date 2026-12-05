import { expect, test } from 'claude-code/testing'

import { archivedIn, recordOf } from '../hooks/sessions'

test("the desktop app's archive index lists archived sessions by local id", () => {
  const index = JSON.stringify({
    v: 1,
    archived: ['local_00000000-0000-4000-8000-00000000000a', 'not-a-local-id', 42],
  })

  expect(archivedIn(index)).toEqual(['local_00000000-0000-4000-8000-00000000000a'])
  expect(archivedIn('')).toEqual([])
  expect(archivedIn('{not json')).toEqual([])
})

test('an app session record lists every conversation it has had, one per /clear', () => {
  const record = JSON.stringify({
    sessionId: 'local_00000000-0000-4000-8000-00000000000a',
    cliSessionId: 'cli-3',
    lastAssistantCliSessionId: 'cli-3',
    priorCliSessionIds: ['cli-1', 'cli-2'],
    isArchived: false,
  })

  expect(recordOf(record)).toEqual({ current: 'cli-3', all: ['cli-1', 'cli-2', 'cli-3'], isArchived: false })
  expect(recordOf(JSON.stringify({ cliSessionId: 'cli-1', isArchived: true }))).toEqual({
    current: 'cli-1',
    all: ['cli-1'],
    isArchived: true,
  })
  expect(recordOf('{not json')).toEqual({ current: null, all: [], isArchived: false })
})
