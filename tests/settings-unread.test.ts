import type { EngineInterface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { readSettings } from '../hooks/settings'

// A file of its own: only here is it certain that nothing was read before.
test('a store that rejects before anything was read gives the defaults', async () => {
  const $ = {
    clock: { now: async () => 0 },
    store: {
      get: async () => {
        throw new Error('locked')
      },
    },
  } as unknown as EngineInterface

  expect(await readSettings($)).toEqual({ motion: true, pane: true })
})
