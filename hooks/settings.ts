// The two switches the person sets, the same in every session on the computer:
// $.store is one file that running sessions share.
import type { EngineInterface } from 'claude-code'

/** motion: the pane's pulse moves. pane: the pane is on at all. */
export type Settings = { motion: boolean; pane: boolean }

/** How long a read is reused: timers and commands ask often. */
const FRESH_MS = 5_000

/** The values last read or saved; the defaults until then. */
let last: Settings = { motion: true, pane: true }
let readAt: number | undefined
/** Counts saves, so a read that one overtook is not kept. */
let saves = 0

/** Anything but a boolean counts as unset, which is on. */
const flag = (value: unknown) => (typeof value === 'boolean' ? value : true)

export async function readSettings($: EngineInterface): Promise<Settings> {
  const now = await $.clock.now()
  if (readAt !== undefined && now >= readAt && now - readAt < FRESH_MS) return last
  const savesBefore = saves
  try {
    const motion = await $.store.get('motion')
    const pane = await $.store.get('pane')
    if (saves === savesBefore) {
      last = { motion: flag(motion), pane: flag(pane) }
      readAt = now
    }
  } catch {
    // Unreadable (locked, say): what was last known stands, and the next call retries.
  }

  return last
}

/** Rejects when the store cannot be written, so the caller can tell the person. */
export async function saveSetting($: EngineInterface, key: keyof Settings, value: boolean): Promise<void> {
  await $.store.set(key, value)
  saves += 1
  last = { ...last, [key]: value }
}
