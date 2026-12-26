// The two switches the person sets, the same in every session on the computer:
// $.store is one file that running sessions share.
import type { EngineInterface } from 'claude-code'

/**
 * motion: the pane's pulse moves. pane: the pane is on at all. paneOnAt: when it
 * was last turned on, in ms, left out if it never was; while it was off nobody
 * wrote, so a status file from before says what may long be over.
 */
export type Settings = { motion: boolean; pane: boolean; paneOnAt?: number }

/** How long a read is reused: timers and commands ask often. */
const FRESH_MS = 5_000

/** The values last read or saved; the defaults until then. */
let last: Settings = { motion: true, pane: true }
let readAt: number | undefined
/** Counts saves, so a read that one overtook is not kept. */
let saves = 0

/** Anything but a boolean counts as unset, which is on. */
const flag = (value: unknown) => (typeof value === 'boolean' ? value : true)

/** `isFresh` asks the store whatever was read before. */
export async function readSettings($: EngineInterface, isFresh = false): Promise<Settings> {
  const now = await $.clock.now()
  // Off is asked for again each time: hardly anything asks then, and /subs has to
  // know at once that the pane was turned on elsewhere.
  if (!isFresh && last.pane && readAt !== undefined && now >= readAt && now - readAt < FRESH_MS) return last
  const savesBefore = saves
  try {
    const motion = await $.store.get('motion')
    const pane = await $.store.get('pane')
    // After `pane`: who sees it on also sees since when.
    const paneOnAt = await $.store.get('paneOnAt')
    if (saves === savesBefore) {
      last = { motion: flag(motion), pane: flag(pane), ...(typeof paneOnAt === 'number' && { paneOnAt }) }
      readAt = now
    }
  } catch {
    // Unreadable (locked, say): what was last known stands, and the next call retries.
  }

  return last
}

/** Rejects when the store cannot be written, so the caller can tell the person. */
export async function saveSetting($: EngineInterface, key: 'motion' | 'pane', value: boolean): Promise<void> {
  // Turned on when it is on already, what the sessions wrote still counts.
  if (key === 'pane' && value && !flag(await $.store.get('pane'))) {
    await $.store.set('paneOnAt', await $.clock.now())
  }
  await $.store.set(key, value)
  saves += 1
  last = { ...last, [key]: value }
  // The next read asks the store, for what other sessions set as well.
  readAt = undefined
}
