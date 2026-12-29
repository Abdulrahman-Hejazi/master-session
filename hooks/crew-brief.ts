// A brief for one of the master agent mode's agents, as pure functions: the two
// lines that say where it works and which handover file is its own. And what the
// mode says when it refuses or reminds.
import type { AgentType, Member } from '../types'
import { TYPES } from './crew-guard'
import { norm } from './guard'

export const OTHER_AGENT = `Master agent: only its own types of agents start here: ${TYPES.map(type => `master-session:${type}`).join(', ')}.`
export const INSIDE_AGENT = 'Master agent: agents start no agents of their own. The master starts them.'
export const TEAMMATE = "Master agent: a teammate can't be followed to its handover file. Start this agent without a `name`."
export const NOT_CHOSEN =
  "Master agent: the user hasn't chosen how agents work yet, so no agent starts. The box comes again with the next one. " +
  'If no box can be shown here, the user types /agent-mode keep or /agent-mode task.'
export const GONE = 'Master agent: this agent is gone. Start a new one and name the files it should read.'

export const askingReason = (again: 'Start this one' | 'Send this') =>
  `Master agent: the user is being asked how agents work here. ${again} again after the answer.`
export const failedReason = (error: unknown) =>
  `Master agent: how agents work here couldn't be read or saved (${error instanceof Error ? error.message : String(error)}), so no agent starts. Tell the user.`
export const atWorkReason = ({ address, id }: Member) =>
  `Master agent: ${address || id} is still at work. Send this once it has reported.`
export const fullReason = (percent: number) =>
  `Master agent: this agent's memory is ${percent}% full, so it gets no more work. Start a new one and name the files it should read.`
export const reminder = (report: string) =>
  `Write your handover file first: ${report}. It needs these parts: Asked, Done or found, Proof, Open questions, Next.`
export const missingNote = (report: string) => `No handover file: ${report} is missing. Tell the user what is missing.`
export const takenReason = (report: string) =>
  `Master agent: the handover file ${report} is there already or belongs to another agent. Take the next number.`
export const noFolderReason = (folder: string) =>
  `Master agent: the folder ${folder} doesn't exist. Write only its path after \`Folder:\` and send the brief again.`

// ---------- briefs ----------

type Label = 'Folder' | 'Handover file'

/** A line that starts with the label, whatever Markdown stands around it, and what follows the label. */
const lineOf = (label: Label) => new RegExp(`^(?:[ \\t>*#\`"'-]|\\d+[.)][ \\t])*${label}[ \\t*\`"']*:(.*)$`, 'gim')

/** The path in what follows a label, without the quotes, backticks and stars around it. */
function pathIn(text: string): string {
  const rest = text.replace(/^(?:[\s*]|[`"'](?=[\s*]))+/, '')

  return (/^([`"'])(.+?)\1/.exec(rest)?.[2] ?? rest.replace(/[\s*`"']+$/, '')).trim()
}

/** The different paths a brief gives under a label. */
const pathsUnder = (label: Label, prompt: string) => [
  ...new Set([...prompt.matchAll(lineOf(label))].map(([, text = '']) => pathIn(text)).filter(path => path !== '')),
]

/** What a brief says in its two lines, or null when one is missing or says two things. */
export function readBrief(prompt: string): { report: string; folder: string } | null {
  const [report, ...reports] = pathsUnder('Handover file', prompt)
  const [folder, ...folders] = pathsUnder('Folder', prompt)
  if (report === undefined || folder === undefined || reports.length > 0 || folders.length > 0) return null

  return { report, folder }
}

/** As norm() does it, but with the letters as they are: for a path that is written down. */
function absolute(raw: string, cwd: string, home?: string): string {
  let path = raw.replace(/\\/g, '/')
  if (home && /^~(\/|$)/.test(path)) path = `${home.replace(/\\/g, '/')}${path.slice(1)}`
  path = path.replace(/^\/([A-Za-z])(\/|$)/, '$1:/')
  if (!/^([A-Za-z]:)?\//.test(path)) path = `${cwd.replace(/\\/g, '/')}/${path}`
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  // A shared drive starts with two slashes, a path with a drive letter with none.
  return `${/^\/{0,2}/.exec(path)?.[0] ?? ''}${parts.join('/')}`
}

/** The handover files that stand in a text, whatever is around them, from `docs/` on. */
const reportsIn = (text: string) =>
  [
    ...text
      .replace(/\\/g, '/')
      .matchAll(/docs\/master-agent\/\d{4}-\d{2}-\d{2}-[^/]+\/\d{2,}-[\w-]+\.md\b/gi),
  ].map(([path]) => path.toLowerCase())

/** Whether a message to the agent that writes `report` gives it another handover file. */
export function namesOther(message: string, report: string): boolean {
  const own = reportsIn(report)

  return [...message.matchAll(lineOf('Handover file'))].some(([line]) => reportsIn(line).some(path => !own.includes(path)))
}

/** The brief with another path under a label. */
const withPath = (prompt: string, label: Label, from: string, to: string) =>
  prompt.replace(lineOf(label), (line, text: string) => line.slice(0, line.length - text.length) + text.replace(from, () => to))

/** Whether a brief can be handed out. It is answered with both its paths made absolute. */
export function briefVerdict(
  type: AgentType,
  prompt: string,
  cwd: string,
  home: string | undefined,
  taken: string[],
): { deny: string } | { report: string; folder: string; prompt: string } {
  const reportForm = `\`Handover file: docs/master-agent/<yyyy-mm-dd>-<topic>/<nn>-${type}.md\``
  const forms: Record<Label, string> = {
    'Handover file': reportForm,
    Folder: '`Folder: <the one repository or folder to work in>`',
  }
  const brief = readBrief(prompt)
  if (!brief) {
    const label = pathsUnder('Handover file', prompt).length === 1 ? 'Folder' : 'Handover file'
    return { deny: `Master agent: a brief needs exactly one line ${forms[label]}. Correct the brief and send it again.` }
  }
  const report = absolute(brief.report, cwd, home)
  const folder = absolute(brief.folder, cwd, home)
  const path = norm(report, cwd)
  const root = `${norm('docs/master-agent', cwd)}/`
  const name = path.startsWith(root) ? path.slice(root.length) : ''
  const [, number = '0'] = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-[^/]+/(\\d{2,})-${type}\\.md$`).exec(name) ?? []
  if (Number(number) === 0) {
    return { deny: `Master agent: ${brief.report} is no handover file for this agent. Write ${reportForm}, numbered from 01.` }
  }
  if (taken.some(one => norm(one, cwd) === path)) return { deny: takenReason(report) }

  return {
    report,
    folder,
    prompt: withPath(withPath(prompt, 'Handover file', brief.report, report), 'Folder', brief.folder, folder),
  }
}
