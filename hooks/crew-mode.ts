// Which sessions are in the master agent mode, and how each one's agents work:
// the mode's own list, and the box that asks the user. Master session keeps
// its list apart, in register.tsx.
import type { EngineInterface } from 'claude-code'

import type { AgentMode } from '../types'
import { MAX_AGE_DAYS, dayOf, isSessionId } from './guard'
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

/** How often a write is tried again when another session wrote the list first. */
const WRITE_TRIES = 5

/** What the list stands at, for a write that may not lose another session's: undefined where that can't be told. */
async function versionOf($: EngineInterface): Promise<number | undefined> {
  const path = `${await configDir($)}/master-agents.txt`
  // Such a write follows no link and, on 0, only makes a new file.
  return (async () => $.fs.stat(path))().then(
    ({ isLink, version }) => (isLink ? undefined : version),
    (error: { message?: string }) => (/\bENOENT$/.test(error.message ?? '') ? 0 : undefined),
  )
}

/**
 * Changes the list. `edit` answers whether there is anything to write, and runs
 * again on the newest list when another session wrote meanwhile.
 */
async function changeCrew(
  $: EngineInterface,
  edit: (entries: Map<string, Entry>, today: string) => boolean | Promise<boolean>,
): Promise<void> {
  for (let tries = 0; tries < WRITE_TRIES; tries++) {
    const version = await versionOf($)
    const { path, today, entries } = await readCrew($)
    if (!(await edit(entries, today))) return
    const text = formatCrew(entries)
    if (version === undefined) return $.fs.write(path, text)
    const written = await $.fs.write(path, text, { ifVersion: version })
    if (written?.isSet !== false) return
  }
  throw new Error('other sessions keep changing the list')
}

// ---------- after a /clear ----------

/**
 * The conversations that a /clear ended in this process, oldest first, and the
 * one that goes on: the first that is asked about after them. The app lists it
 * a moment late, and a terminal never does.
 */
let cleared: { ids: string[]; to?: string } = { ids: [] }

/** The earlier conversations of this same session, as far as this process saw them. */
function clearedBefore(id: string): string[] {
  const { ids } = cleared
  const at = ids.indexOf(id)
  if (at !== -1) return ids.slice(0, at)
  if (ids.length > 0) cleared.to ??= id

  return cleared.to === id ? ids : []
}

/** Notes that a conversation ended. It goes on in a new one only after a /clear. */
export function noteEnd(id: string, isCleared: boolean): void {
  cleared = { ids: isCleared ? [...clearedBefore(id), id] : [] }
}

/**
 * After a /clear: the new conversation goes on the list, with the mode of the
 * one before. Answers that mode; for a session without it nothing is read.
 */
export async function carryCrewMode($: EngineInterface): Promise<CrewMode | null> {
  const id = await $.session.id()
  // Asked about before the end of the earlier one was told, the new one counted as off.
  let isOn = seen?.mode != null || (seen?.id === id && seen.wasOn === true)
  if (clearedBefore(id).length === 0) {
    // Nobody said that the earlier one ended: it is the one seen last, or before this one.
    const isSeen = seen?.id === id
    const before = isSeen ? seen?.earlier : seen?.id
    if (before === undefined) return isSeen ? (seen?.mode ?? null) : null
    cleared = { ids: [...clearedBefore(before), before], to: id }
    isOn ||= isSeen
  }
  if (!isOn) return null
  // If it can't be written now, the next prompt adds it, and until then the earlier one says the mode.
  await renewCrewMode($).catch(() => undefined)

  return crewMode($).catch(() => modeNow($))
}

// ---------- this session's mode ----------

/** The mode of this conversation, or of the newest one before a /clear that is on the list. */
async function modeIn($: EngineInterface, id: string, entries: Map<string, Entry>): Promise<CrewMode | null> {
  if (entries.size === 0) return null
  const newestOf = (ids: string[]) => entries.get([...ids].reverse().find(one => entries.has(one)) ?? '')?.mode

  return newestOf([...clearedBefore(id), id]) ?? newestOf(await knownSiblings($, id)) ?? null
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
 *  earlier conversations, and writes nothing when none is there. */
export async function setCrewMode($: EngineInterface, mode: CrewMode | null): Promise<void> {
  const id = await $.session.id()
  if (!isSessionId(id)) return
  let isChanged = false
  await changeCrew($, async (entries, today) => {
    if (mode) entries.set(id, { day: today, mode })
    isChanged =
      mode !== null ||
      [id, ...clearedBefore(id), ...(await knownSiblings($, id))].map(one => entries.delete(one)).some(Boolean)
    return isChanged
  })
  if (!isChanged) return
  begun += 1
  landed = begun
  seen = { id, mode, until: Infinity }
}

/** Renews this session's date once a day, so that only sessions nobody uses
 *  lapse, and adds the new conversation's id after a /clear. */
export async function renewCrewMode($: EngineInterface): Promise<void> {
  const [id, list] = await Promise.all([$.session.id(), readCrew($)])
  const isNew = ({ entries, today }: Pick<typeof list, 'entries' | 'today'>) => entries.get(id)?.day !== today
  if (!isNew(list) || !isSessionId(id)) return
  await changeCrew($, async (entries, today) => {
    const mode = isNew({ entries, today }) ? await modeIn($, id, entries) : null
    if (mode) entries.set(id, { day: today, mode })
    return mode !== null
  })
}

// ---------- the mode as it was seen last ----------

/** How long an answer stands that the list did not give. */
const RETRY_MS = 30_000

/**
 * The mode as last read or saved, in which conversation, and until when that
 * stands; the conversation seen before, and whether the mode was on there.
 */
type Seen = { id: string; mode: CrewMode | null; until: number; earlier?: string; wasOn?: boolean }

let seen: Seen | undefined
/** Counts the reads as they begin: one that is overtaken changes nothing. */
let begun = 0
let landed = 0

/** Notes what a read of the list said: undefined when it failed, which leaves what was known of this session. */
async function remember($: EngineInterface, turn: number, id: string, mode: CrewMode | null | undefined) {
  const retryAt = (await $.clock.now()) + RETRY_MS
  if (turn < landed) return
  const before = seen
  const isSame = before?.id === id
  const earlier = isSame ? before.earlier : before?.id
  const wasOn = isSame ? before.wasOn : before?.mode != null
  landed = turn
  if (mode !== undefined) seen = { id, mode, until: Infinity, earlier, wasOn }
  else if (before && isSame) seen = { ...before, until: Math.max(before.until, retryAt) }
  else {
    const isAfterClear = before !== undefined && clearedBefore(id).includes(before.id)
    seen = { id, mode: isAfterClear ? before.mode : null, until: retryAt, earlier, wasOn }
  }
}

/**
 * This session's mode for those who ask often: the list is read for a
 * conversation that wasn't asked about yet, and with `isFresh`. While it can't
 * be read the mode is as it was seen last in this session, or off.
 */
export async function modeNow($: EngineInterface, isFresh = false): Promise<CrewMode | null> {
  const id = await $.session.id()
  if (!isFresh && seen?.id === id && (await $.clock.now()) < seen.until) return seen.mode
  await crewMode($).catch(() => undefined)

  return seen?.id === id ? seen.mode : null
}

// ---------- what the model is told ----------

/**
 * How agents work, in the words for the model. They go into the conversation,
 * once for each choice: the system prompt of one that has begun stays as it is.
 */
export const MODE_TOLD: Record<CrewMode, string> = {
  keep:
    'Master agent: agents in this session are kept. Each one stays and remembers its work until the session ends, ' +
    'but a reviewer always starts fresh.',
  task:
    'Master agent: agents in this session do one task each. One that has reported is gone: ' +
    'start a new one for the next task.',
  ask:
    "Master agent: the user hasn't chosen yet how agents work in this session. " +
    'The box comes again when the next agent starts.',
}

/** Adds a choice made while the model works to the conversation. The model reads it with its next request. */
export async function tellMode($: EngineInterface, mode: CrewMode): Promise<void> {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: MODE_TOLD[mode] }] } })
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
