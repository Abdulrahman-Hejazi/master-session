// What /subs (and /sub-sessions) answers: the group or one of its sessions as
// text, and the pane turned on or off.
import type { EngineInterface } from 'claude-code'

import type { Group } from '../types'
import { fromTranscript } from './live'
import { publishAgain } from './publish'
import { readSessions } from './sessions'
import { readSettings, saveSetting } from './settings'
import { namedText, summaryText } from './summary'
import { readGroup } from './watch'

/** The pane's two moves, which need the state that register.tsx keeps. */
type Pane = Record<'show' | 'close', () => Promise<void>>

/**
 * Whether the session runs in a terminal, where the person wants no pane. A
 * pane is the session's, so an app that is attached as well gets none either.
 */
export async function isInCli($: EngineInterface): Promise<boolean> {
  const surfaces: readonly string[] = await $.session.surfaces().catch(() => [])

  return surfaces.includes('terminal')
}

/** The group as it is now, or outside any group the sessions that the list shows. */
async function groupToTell($: EngineInterface, useFiles: boolean): Promise<Group> {
  const now = await $.clock.now()
  const group = await readGroup($, now, { useFiles })
  if (group.me.role !== 'none') return group
  // Read here, not taken from the list: that can be older.
  const { views } = await readSessions($, now)

  return { ...group, others: views.map(view => ({ ...fromTranscript(view, ''), at: now })) }
}

/** /subs off and /subs on, for every session. Answers what to tell the person. */
async function switchPane($: EngineInterface, word: 'on' | 'off', pane: Pane): Promise<string> {
  try {
    await saveSetting($, 'pane', word === 'on')
  } catch {
    return `The pane could not be turned ${word}: the setting was not saved. Try /subs ${word} again.`
  }
  if (word === 'off') {
    await pane.close().catch(() => undefined)
    return 'The pane is off in every session. Turn it back on with /subs on.'
  }
  publishAgain($)
  await pane.show()

  return (await isInCli($))
    ? 'The pane is on, but never in a terminal: it opens in the desktop app and VS Code. /subs answers here as text.'
    : 'The pane is on.'
}

/** What /subs answers to the words after it. */
export async function answerSubs($: EngineInterface, args: string, pane: Pane): Promise<string> {
  const query = args.trim()
  const word = query.toLowerCase()
  if (word === 'on' || word === 'off') return switchPane($, word, pane)
  const isOn = (await readSettings($)).pane
  if (query !== '') return namedText(await groupToTell($, isOn), query, await $.clock.now())
  if (isOn) await pane.show()
  const text = summaryText(await groupToTell($, isOn))

  return isOn || (await isInCli($)) ? text : `${text}\n\nThe pane is off. Turn it on with /subs on.`
}
