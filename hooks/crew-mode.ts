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
const QUESTION = 'How should agents work in this session?'
const CHOICES: readonly { mode: AgentMode; label: string; description: string }[] = [
  { mode: 'keep', label: 'Keep them', description: 'Each agent stays and remembers its work until the session ends' },
  { mode: 'task', label: 'Per task', description: 'Each agent does one task, writes its file and is gone' },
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

/** Null when the mode is off in this session. */
export async function crewMode($: EngineInterface): Promise<CrewMode | null> {
  const [id, { entries }] = await Promise.all([$.session.id(), readCrew($)])

  return modeIn($, id, entries)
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

// ---------- the user's choice ----------

/** Null for anything but one of the two labels, the user's own words included. */
export function readChoice(answer: string): AgentMode | null {
  return CHOICES.find(({ label }) => label === answer.trim())?.mode ?? null
}

type BoxResult = { answers?: Record<string, unknown>; afkTimeoutMs?: number; followUp?: boolean }

/** What the user picked or typed in the box; '' when it was refused, failed, closed by itself
 *  (`afkTimeoutMs`), was left without an answer, or they asked for other questions (`followUp`). */
function answerIn(outcome: { result?: unknown; isError?: boolean }): string {
  if (outcome.isError) return ''
  const { answers, afkTimeoutMs, followUp } = (outcome.result ?? {}) as BoxResult
  if (afkTimeoutMs !== undefined || followUp) return ''
  const answer = answers?.[QUESTION]

  return typeof answer === 'string' ? answer : ''
}

/** Asks the user how agents work here and saves the choice. Null, with nothing
 *  saved, when they chose neither, or when the mode is off by the time they
 *  answer. Rejects before asking when the list can't be read, and after it when
 *  the choice can't be saved. */
export async function askMode($: EngineInterface): Promise<AgentMode | null> {
  const current = await crewMode($)
  const options = CHOICES.map(({ mode, label, description }) => ({
    label,
    description: mode === current ? `${description} (on now)` : description,
  }))
  const answer = await $.tool
    .call({ tool: 'AskUserQuestion', questions: [{ question: QUESTION, header: 'Agents', multiSelect: false, options }] })
    .then(answerIn, () => '')
  const choice = readChoice(answer)
  if (!choice || !(await crewMode($))) return null
  await setCrewMode($, choice)

  return choice
}
