import type { EngineInterface } from 'claude-code'
import { expect, mock, test, type MockClock } from 'claude-code/testing'

import { readSettings, saveSetting } from '../hooks/settings'

// The module's cache outlives a test, so each starts its clock in an hour of its
// own: what another test cached is never still fresh.
const HOUR = 60 * 60_000

// Nothing registers these calls in the plugin yet, so the module is handed them
// directly: the mocked clock's time, and a store held here. `isBroken` makes
// every store call reject; `delayMs` answers a read late, with the value it
// found when asked.
function host(clock: MockClock, entries: Record<string, unknown> = {}) {
  const store = { entries, isBroken: false, delayMs: 0 }
  const check = () => {
    if (store.isBroken) throw new Error('locked')
  }
  const $ = {
    clock: { now: async () => clock.now() },
    store: {
      get: async (key: string) => {
        check()
        const value = store.entries[key]
        if (store.delayMs > 0) await clock.sleep(store.delayMs)
        return value
      },
      set: async (key: string, value: unknown) => {
        check()
        store.entries[key] = value
      },
    },
  } as unknown as EngineInterface

  return { $, store }
}

test('an empty store gives both settings on', async (_, on) => {
  const { $ } = host(mock.clock(on, { now: 1 * HOUR }))

  expect(await readSettings($)).toEqual({ motion: true, pane: true })
})

test('a stored value that is not a boolean counts as unset', async (_, on) => {
  const { $ } = host(mock.clock(on, { now: 2 * HOUR }), { motion: 'yes', pane: false })

  expect(await readSettings($)).toEqual({ motion: true, pane: false })
})

test('a value changed underneath shows after 5 s and not before', async (_, on) => {
  const clock = mock.clock(on, { now: 3 * HOUR })
  const { $, store } = host(clock)
  await readSettings($)
  store.entries.motion = false

  await clock.advance(4_999)
  expect((await readSettings($)).motion).toBe(true)
  await clock.advance(2)
  expect((await readSettings($)).motion).toBe(false)
})

test('a save is stored and shows at once', async (_, on) => {
  const { $, store } = host(mock.clock(on, { now: 4 * HOUR }))
  await readSettings($)

  await saveSetting($, 'pane', false)

  expect(await readSettings($)).toEqual({ motion: true, pane: false })
  expect(store.entries.pane).toBe(false)
})

test('a store that rejects keeps the values last read', async (_, on) => {
  const clock = mock.clock(on, { now: 5 * HOUR })
  const { $, store } = host(clock, { motion: false, pane: false })
  await readSettings($)
  store.isBroken = true
  await clock.advance(5_001)

  expect(await readSettings($)).toEqual({ motion: false, pane: false })
})

test('a write that fails rejects and leaves the cached value', async (_, on) => {
  const { $, store } = host(mock.clock(on, { now: 6 * HOUR }))
  await readSettings($)
  store.isBroken = true

  await expect(saveSetting($, 'motion', false)).rejects.toThrow('locked')

  expect((await readSettings($)).motion).toBe(true)
})

test('a read under way during a save does not bring the old value back', async (_, on) => {
  const clock = mock.clock(on, { now: 7 * HOUR })
  const { $, store } = host(clock)
  store.delayMs = 100
  const reading = readSettings($)
  await clock.settle()
  await saveSetting($, 'motion', false)
  store.delayMs = 0
  await clock.advance(200)
  await reading

  expect((await readSettings($)).motion).toBe(false)
})

test('turning the pane on keeps the time it was turned on, and doing so again does not move it', async (_, on) => {
  const clock = mock.clock(on, { now: 8 * HOUR })
  const { $, store } = host(clock)
  await saveSetting($, 'pane', true)
  expect((await readSettings($)).paneOnAt).toBe(undefined)

  await saveSetting($, 'pane', false)
  await clock.advance(1_000)
  await saveSetting($, 'pane', true)
  await clock.advance(1_000)
  await saveSetting($, 'pane', true)
  expect(store.entries).toEqual({ pane: true, paneOnAt: 8 * HOUR + 1_000 })
  expect((await readSettings($)).paneOnAt).toBe(8 * HOUR + 1_000)
})

test('after a save, what another session set meanwhile shows at once too', async (_, on) => {
  const clock = mock.clock(on, { now: 9 * HOUR })
  const { $, store } = host(clock, { pane: false })
  await readSettings($)
  // Another session turns the pane on, and this one does so just after.
  Object.assign(store.entries, { pane: true, paneOnAt: 9 * HOUR + 500 })
  await clock.advance(1_000)
  await saveSetting($, 'pane', true)
  expect(await readSettings($)).toEqual({ motion: true, pane: true, paneOnAt: 9 * HOUR + 500 })
})
