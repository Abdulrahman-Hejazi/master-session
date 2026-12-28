// Which drawing the pane shows, and which one loads behind it. The app puts a
// changed drawing in the old one's place at once, and shows nothing there until
// it has loaded, so each change would blink. Pure, so the tests can hold it.
import type { drawDiagram } from './diagram'

/** How long a drawing gets to load before it takes the other's place. */
export const LOAD_MS = 400
/** A drawing this long past its last dot was hidden meanwhile: shown again it would run them again. */
const STALE_MS = 1_000

export type Drawing = Pick<ReturnType<typeof drawDiagram>, 'source' | 'alt' | 'layout'> & {
  /** What it looks like without its dots and its clock, to tell a change by. */
  still: string
  dots: string[]
  /** When its last dot is over; null without any. */
  endsAt: number | null
}

export type Frames = { shown: Drawing; next: { drawing: Drawing; since: number } | null }

/** The drawings to have in the pane now: a change waits while another one loads. */
export function framesAt(
  now: number,
  was: Frames | undefined,
  isCurrent: (drawing: Drawing) => boolean,
  draw: () => Drawing,
): Frames {
  const isLoaded = was?.next && now - was.next.since >= LOAD_MS
  const shown = isLoaded ? was?.next?.drawing : was?.shown
  const next = isLoaded ? null : (was?.next ?? null)
  if (shown === undefined || (shown.endsAt !== null && now - shown.endsAt > STALE_MS)) {
    return { shown: draw(), next: null }
  }

  return { shown, next: next ?? (isCurrent(shown) ? null : { drawing: draw(), since: now }) }
}
