// Which sessions are in the master agent mode, and how each one's agents work:
// the mode's own list, and the box that asks the user. Master session keeps
// its list apart, in register.tsx.
import type { EngineInterface } from 'claude-code'

import type { AgentMode } from '../types'
import { MAX_AGE_DAYS, dayOf, isSessionId } from './guard'
import { ownAppId } from './publish'
import { configDir, knownSiblings } from './sessions'

/** 'ask': the mode is on, and the user has made no choice yet. */
export type CrewMode = AgentMode | 'ask'

type Entry = { day: string; mode: CrewMode }

const MODES: readonly string[] = ['keep', 'task', 'ask'] satisfies CrewMode[]
/** The box takes labels alone, so the question says what they mean. */
const QUESTION =
  'How should agents work in this session? ' +
  'Keep them: each agent stays and remembers its work until the session ends. ' +
  'Per task: each agent does one task, writes its file and is gone.'
const CHOICES: readonly { mode: AgentMode; label: string }[] = [
  { mode: 'keep', label: 'Keep them' },
  { mode: 'task', label: 'Per task' },
]

// ---------- the list ----------

/** The list's text → id → day and mode, dropping malformed and stale lines. */
export function parseCrew(text: string, today: string): Map<string, Entry> {
  const cutoff = dayOf(Date.parse(`${today}T00:00:00Z`) - MAX_AGE_DAYS * 86_400_000)
  const entries = new Map<string, Entry>()
  for (const line of text.split('\n')) {
    const [id = '', day = '', mode = ''] = line.trim().split('\t')
    if (!isSessionId(id) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < cutoff || !MODES.includes(mode)) continue
    entries.set(id, { day, mode: mode as CrewMode })
  }

  return entries
}

export function formatCrew(entries: Map<string, Entry>): string {
  return [...entries]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, { day, mode }]) => `${id}\t${day}\t${mode}\n`)
    .join('')
}

/** Rejects when the list is there but can't be read, so that it is never taken for empty and written over. */
async function readCrew($: EngineInterface) {
  const path = `${await configDir($)}/master-agents.txt`
  const today = dayOf(await $.clock.now())
  const text = await $.fs.read(path).catch(async (error: { message?: string }) => {
    // Claude Code 2.1.358 was seen to end the message for a missing file with this, which its types
    // promise for `fs.stat` alone. `fs.exists` answers for a version that words it differently.
    if (/\bENOENT$/.test(error.message ?? '')) return ''
    const isThere = await (async () => $.fs.exists(path))().catch(() => true)
    if (!isThere) return ''
    throw error
  })

  return { path, today, entries: parseCrew(text, today) }
}

/** This session's mode. A /clear gives it a new conversation id: until that one
 *  is on the list, the newest of its earlier conversations there says it. */
async function modeIn($: EngineInterface, id: string, entries: Map<string, Entry>): Promise<CrewMode | null> {
  const own = entries.get(id)
  if (own) return own.mode
  if (entries.size === 0) return null
  const newest = [...(await knownSiblings($, id))].reverse().find(one => entries.has(one))

  return (newest !== undefined && entries.get(newest)?.mode) || null
}

/** Null when the mode is off in this session. Rejects when the list can't be read. */
export async function crewMode($: EngineInterface): Promise<CrewMode | null> {
  begun += 1
  const turn = begun
  const id = await $.session.id()
  try {
    const { entries } = await readCrew($)
    const mode = await modeIn($, id, entries)
    await remember($, turn, id, mode).catch(() => undefined)
    return mode
  } catch (error) {
    await remember($, turn, id, undefined).catch(() => undefined)
    throw error
  }
}

/** Puts this session on the list with its mode; null takes it off, with all its
 *  app session's conversations, and writes nothing when none is there. */
export async function setCrewMode($: EngineInterface, mode: CrewMode | null): Promise<void> {
  const id = await $.session.id()
  if (!isSessionId(id)) return
  const { path, today, entries } = await readCrew($)
  if (mode) entries.set(id, { day: today, mode })
  else if (![id, ...(await knownSiblings($, id))].map(one => entries.delete(one)).some(Boolean)) return
  await $.fs.write(path, formatCrew(entries))
  begun += 1
  landed = begun
  seen = { id, appId: ownAppId(), mode, until: Infinity }
}

/** Renews this session's date once a day, so that only sessions nobody uses
 *  lapse, and adds the new conversation's id after a /clear. */
export async function renewCrewMode($: EngineInterface): Promise<void> {
  const [id, { path, today, entries }] = await Promise.all([$.session.id(), readCrew($)])
  if (entries.get(id)?.day === today || !isSessionId(id)) return
  const mode = await modeIn($, id, entries)
  if (!mode) return
  entries.set(id, { day: today, mode })
  await $.fs.write(path, formatCrew(entries))
}

// ---------- the mode as it was seen last ----------

/** How long an answer stands that the list did not give. */
const RETRY_MS = 30_000

/**
 * The mode as last read or saved, in which conversation and app session, and until when that stands.
 * `earlier` is set while the answer is one from before a /clear: the conversation that it was read in.
 */
type Seen = { id: string; appId: string; mode: CrewMode | null; until: number; earlier?: string }

let seen: Seen | undefined
/** Counts the reads as they begin: one that is overtaken changes nothing. */
let begun = 0
let landed = 0

/** Notes what a read of the list said: undefined when it failed, which leaves what was known of this conversation. */
async function remember($: EngineInterface, turn: number, id: string, mode: CrewMode | null | undefined) {
  const before = seen
  const appId = ownAppId()
  const retryAt = (await $.clock.now()) + RETRY_MS
  const isSame = before?.id === id
  const earlier = isSame ? before.earlier : before?.id
  // After a /clear the app lists the new conversation a moment late: until then a mode that was on stays on.
  const isAfterClear = async () =>
    before?.mode != null &&
    earlier !== undefined &&
    appId !== '' &&
    before.appId === appId &&
    (mode === undefined || !(await knownSiblings($, id)).includes(earlier))
  let next: Seen = { id, appId, mode: mode ?? null, until: mode === undefined ? retryAt : Infinity }
  if (before && mode === undefined && isSame) next = { ...before, until: Math.max(before.until, retryAt) }
  else if (before && !mode && (await isAfterClear())) next = { ...before, id, until: retryAt, earlier }
  if (turn < landed) return
  landed = turn
  seen = next
}

/**
 * This session's mode for those who ask often: the list is read for a
 * conversation that wasn't asked about yet, and with `isFresh`. While it can't
 * be read the mode is as it was seen last in this conversation, or off.
 */
export async function modeNow($: EngineInterface, isFresh = false): Promise<CrewMode | null> {
  const id = await $.session.id()
  const now = await $.clock.now()
  // An answer from before a /clear is none after a resume, which leaves the app session.
  const isStill = seen?.earlier === undefined || seen.appId === ownAppId()
  if (!isFresh && seen?.id === id && now < seen.until && isStill) {
    // The app can know this session later than the list.
    seen.appId ||= ownAppId()
    return seen.mode
  }
  await crewMode($).catch(() => undefined)

  return seen?.id === id ? seen.mode : null
}

// ---------- the user's choice ----------

/** Null for anything but one of the two labels, the user's own words included. */
export function readChoice(answer: string): AgentMode | null {
  return CHOICES.find(({ label }) => label === answer.trim())?.mode ?? null
}

/** Asks the user how agents work here and saves the choice. Null, with nothing
 *  saved, when they chose neither, or when the mode is off by the time they
 *  answer. Rejects before asking when the list can't be read, and after it when
 *  the choice can't be saved. */
export async function askMode($: EngineInterface): Promise<AgentMode | null> {
  const current = await crewMode($)
  const chosen = CHOICES.find(({ mode }) => mode === current)
  const question = chosen ? `${QUESTION} Now: ${chosen.label}.` : QUESTION
  // It rejects when the user dismisses the box, and when there is nobody to ask.
  const answer = await $.ui
    .ask(question, { options: CHOICES.map(({ label }) => label), header: 'Agents' })
    .catch(() => '')
  const choice = readChoice(answer)
  if (!choice || !(await crewMode($))) return null
  await setCrewMode($, choice)

  return choice
}
