import { expect, test } from 'claude-code/testing'

import { archivedIn, cliIdsOf } from '../hooks/sessions'

test("the desktop app's archive index lists archived sessions by local id", () => {
  const index = JSON.stringify({
    v: 1,
    archived: ['local_00000000-0000-4000-8000-00000000000a', 'not-a-local-id', 42],
  })

  expect(archivedIn(index)).toEqual(['local_00000000-0000-4000-8000-00000000000a'])
  expect(archivedIn('')).toEqual([])
  expect(archivedIn('{not json')).toEqual([])
})

test('a session record names the Claude Code session behind it', () => {
  const record = JSON.stringify({
    sessionId: 'local_00000000-0000-4000-8000-00000000000a',
    cliSessionId: 'cli-1',
    lastAssistantCliSessionId: 'cli-1',
    isArchived: true,
  })

  expect(cliIdsOf(record)).toEqual(['cli-1'])
  expect(cliIdsOf(JSON.stringify({ cliSessionId: 'cli-1', lastAssistantCliSessionId: 'cli-2' }))).toEqual([
    'cli-1',
    'cli-2',
  ])
  expect(cliIdsOf('{not json')).toEqual([])
})
