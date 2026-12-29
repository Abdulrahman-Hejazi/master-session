// The master agent mode's rules, as pure functions: what its master and each of
// the eight agent types may do. They refuse the usual ways out of a job and are
// no sandbox. Master session's own rules are in guard.ts, and crew-shell.ts reads
// the commands.
//
// Known gaps. The shell of an implementer or tester can write any file, and what
// its scripts run isn't seen (more in crew-shell.ts). For the git agent, `rebase
// --exec`, `bisect run`, `submodule foreach`, `gh alias`, git's hooks and GIT_*
// variables can run programs. A code host's connector known only by an id passes
// for names that other tools have too, such as create_branch. In a search by the
// master a name decides what is a file: one without an extension that isn't
// listed below passes, and a folder such as `billing.api` is refused. A browser
// that opens a file:// page shows the master any file.
import type { AgentType } from '../types'
import {
  LOOKERS,
  SHELLS,
  SUBSTITUTED,
  callsMethod,
  commandsOf,
  isEncoded,
  isLooker,
  isXargs,
  programOf,
  readCommand,
  shellOf,
  wrappedCommand,
  type Script,
  type Shell,
} from './crew-shell'
import { EDIT_TOOLS, editTargets, isReadOnlyVc, norm, toolVariables, under } from './guard'

export const TYPES: readonly AgentType[] = [
  'explorer', 'analyst', 'planner', 'implementer', 'tester', 'reviewer', 'docs-writer', 'git-agent',
]

/** 'master-session:tester' → 'tester'; null for anyone else's agents. */
export function typeOf(agentType: string): AgentType | null {
  return TYPES.find(type => agentType === `master-session:${type}`) ?? null
}

/** agents: ids and names it may write to. */
export type MasterAt = { cwd: string; home?: string; ownMaster: string | null; agents: string[] }

/** cwd: the master's folder. folder: where the brief sends the agent. report: its handover file, absolute, '' when unknown. */
export type AgentAt = { cwd: string; home?: string; folder: string; report: string }

// ---------- what a refusal says ----------

/** What every agent may ask git; `--version` too. */
const LOOKS = 'status, log, diff, show, blame, ls-files, rev-parse, grep, describe, merge-base, ls-tree, cat-file, check-ignore'
const GIT_ASKS = `${LOOKS} and branch --show-current`

const MASTER_READS =
  "Master agent: the master doesn't open code. Give this to an explorer or an analyst; " +
  'the master reads .md files and searches them with a glob such as `docs/**/*.md`.'
const MASTER_EDITS = 'Master agent: the master changes only .md files. Give code to an implementer, tests to a tester and other text to a docs writer.'
const MASTER_HANDOVER =
  "Master agent: a handover file is changed only by the agent it belongs to. Write in the request's 00-plan.md, or ask that agent."
const MASTER_RUNS =
  'Master agent: the master runs no commands. Give builds and scripts to an implementer, tests to a tester and git to the git agent.'
const MASTER_AGENTS =
  `Master agent: the master starts only its own types, without \`isolation\`: the brief names their folder. Use one of ${TYPES.map(type => `master-session:${type}`).join(', ')}.`
const MASTER_SESSIONS =
  'Master agent: the master writes only to its agents and its own master, and starts no sessions or worktrees. Give the work to one of its agents.'
const MASTER_WRITES_TO =
  'Master agent: the master writes only to its agents and its own master. ' +
  'An agent from before a restart or a /clear is gone: start a new one and name the files it should read.'
export const MODE_REASON = "Master agent: only the user turns a mode on or off. Leave the modes' skills and lists of sessions to them."
const CODE_HOST = "Master agent: a code host's connector is for the git agent only. Leave this to the git agent."

const AGENT_STARTS =
  'Master agent: agents start no agents of their own. Say under Next in your handover file which type should do it; the master starts it.'
const AGENT_ASKS = "Master agent: agents don't ask the user. Put it under Open questions in your handover file; the master asks."
const AGENT_WRITES_TO =
  'Master agent: agents start no sessions and write to nobody. Put it in your handover file; the master passes it on.'
const AGENT_WORKTREE = 'Master agent: worktrees are made and removed by the git agent. Work in the folder your brief names.'
const AGENT_HANDOVER =
  'Master agent: in docs/master-agent an agent writes only its own handover file, the one its brief names. The rest is left to the master and the other agents.'

const ONLY_LOOKING =
  `Master agent: this agent runs only cd, git that looks (${GIT_ASKS}; no \`-c\`) and ${LOOKERS}. A pipe is fine, but no output to a file ` +
  'and no flag that writes, deletes or runs a program. An implementer or a tester runs the rest, and the git agent changes git.'
const ONLY_GIT =
  `Master agent: the git agent runs only cd, git, gh, glab and ${LOOKERS}. A pipe is fine, but no output to a file ` +
  'and no flag or git setting that writes, deletes or runs a program. An implementer or a tester runs the rest.'
const CODER_GIT =
  `Master agent: with git, gh and glab this agent changes nothing. It may run git ${GIT_ASKS}, without \`-c\` or --output; ` +
  'leave the rest to the git agent.'
const UNREADABLE =
  "Master agent: this command can't be checked, because it is encoded or a quote in it doesn't close. " +
  'Write it another way, and leave changes in git to the git agent.'

const editReason = (type: AgentType) => {
  if (type === 'tester') return "Master agent: a tester changes only test files, in its brief's folder. Leave other code to an implementer."
  if (type === 'docs-writer') return 'Master agent: a docs writer changes only .md and .txt files. Leave code to an implementer.'

  return (
    'Master agent: this agent changes no file but its own handover file. ' +
    'Leave code to an implementer, tests to a tester and docs to a docs writer.'
  )
}

// ---------- tools ----------

export const AGENT_TOOLS = new Set(['Agent', 'Task'])
const APP_MESSAGE = 'mcp__ccd_session_mgmt__send_message'
/** Tools that make another session run. */
const SESSION_STARTS = new Set([
  'mcp__ccd_session__start_session', 'mcp__ccd_session__hand_off_to_session', 'RemoteTrigger',
  'mcp__scheduled-tasks__create_scheduled_task', 'mcp__scheduled-tasks__update_scheduled_task',
  'mcp__scheduled-tasks__run_scheduled_task',
])
const WORKTREE_TOOLS = new Set(['EnterWorktree', 'ExitWorktree', 'mcp__ccd_host__clean_up_worktrees'])
/** The app's own pull request tools are a code host's; this one only looks. */
const PR_STATUS = 'mcp__ccd_pr__get_status'
const READ_TERMINAL = 'mcp__terminal__read_terminal'
/** Tools that run the `command` they are given, and the shells that may read it: a terminal has the user's own. */
const COMMAND_TOOLS = new Map<string, Shell[]>([
  ['Bash', ['sh']], ['Monitor', ['sh']], ['PowerShell', ['powershell']], ['mcp__terminal__run_in_terminal', ['powershell', 'sh']],
])
/** The skill of either mode, also when copied into the user's own skills. */
const MODE_SKILL = /\bmaster-(agent|session)\b/i
const OWN_SKILL = /^(master-session:)?master-agent$/
/** The lists of sessions in either mode. */
const MODE_LIST = /master-(agents|sessions)\.txt/i

const IDE_DIAGNOSTICS = 'mcp__ide__getDiagnostics'
/** Tools that run something without a command. The preview starts a server by name; with a url it only opens a page. */
const runsCode = (tool: string, input: Record<string, unknown>) =>
  tool === 'mcp__ide__executeCode' || (tool === 'mcp__Claude_Browser__preview_start' && input.name !== undefined)

/**
 * Tools of GitHub's and GitLab's own servers, for a connector known only by an
 * id. Names that design tools, trackers or databases use too are left out, such
 * as create_branch, list_issues and search.
 */
const CODE_HOST_TOOLS = new Set([
  // GitHub: files, commits and repositories
  'get_file_contents', 'create_or_update_file', 'delete_file', 'push_files', 'get_repository_tree',
  'get_commit', 'list_commits', 'search_commits', 'search_code', 'run_secret_scanning',
  'create_repository', 'fork_repository', 'search_repositories', 'list_repository_collaborators',
  'list_releases', 'get_latest_release', 'get_release_by_tag',
  // GitHub: pull requests, issues and actions
  'create_pull_request', 'create_pull_request_with_copilot', 'list_pull_requests', 'search_pull_requests',
  'pull_request_read', 'pull_request_review_write', 'get_pull_request', 'get_pull_request_diff', 'get_pull_request_files',
  'update_pull_request', 'update_pull_request_branch', 'merge_pull_request', 'request_copilot_review',
  'add_comment_to_pending_review', 'add_reply_to_pull_request_comment',
  'issue_read', 'issue_write', 'sub_issue_write', 'add_issue_comment', 'update_issue_comment', 'assign_copilot_to_issue',
  'actions_get', 'actions_list', 'actions_run_trigger', 'get_job_logs',
  // GitLab
  'create_merge_request', 'get_merge_request', 'list_merge_requests', 'update_merge_request', 'merge_merge_request',
  'approve_merge_request', 'get_merge_request_commits', 'get_merge_request_diffs', 'get_merge_request_pipelines',
  'get_pipeline_jobs', 'manage_pipeline', 'create_workitem_note', 'get_workitem_notes', 'semantic_code_search',
])

/** Whether a tool belongs to a connector to a code host. */
export function isCodeHost(tool: string): boolean {
  const [, server = '', name = ''] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? []

  return /github|gitlab|bitbucket|^ccd_pr$/i.test(server) || CODE_HOST_TOOLS.has(name)
}

// ---------- files ----------

const textOf = (value: unknown) => (typeof value === 'string' ? value : '')

const isMarkdown = (path: string) => /\.md$/i.test(path)

/** norm(), and for Windows also without the dots and spaces that it ignores at the end of a name. */
function placeOf(raw: string, at: { cwd: string; home?: string }): string {
  const path = norm(raw, at.cwd, at.home)

  return /^[a-z]:/.test(path) ? path.replace(/[. ]+(?=\/|$)/g, '') : path
}

/** `path` is one that placeOf() gave. */
const isInHandovers = (path: string) => path.includes('/docs/master-agent/')

/** Whether every file a glob finds is Markdown: `{*.ts,*.md}`, `*.ts *.md` and `!*.md` are not such globs. */
const isMarkdownGlob = (glob: string) => /^[^!\s,{}]+\.md$/i.test(glob.replace(/\{[^{}]*\}/g, '_'))

/** Files without an extension, and dotfiles, in lower case: a search in one ignores its glob. */
const BARE_FILE =
  /(^|\/)((make|docker|jenkins|gem|proc|rake|vagrant|brew|pod|just)file|license|notice|readme|changelog|codeowners|gradlew|mvnw|\.env|\.\w+(rc|ignore|attributes|modules))$/i

/** Whether a path that norm() gave looks like a file: `src/a.ts` and `Makefile`, not `docs/v1.2`. */
const isFile = (path: string) => /[^/]\.(?!\d+$)[^/.]+$/.test(path) || BARE_FILE.test(path)

const TEST_FOLDERS = [
  /^(tests?|spec|__(tests|mocks|snapshots|fixtures)__|e2e|cypress|testdata|testfixtures|.+\.(unit|integration|functional|e2e)?tests?)$/i,
  // The capital tells ShopTests from latests. Kotlin and Gradle name commonTest, androidUnitTest and so on.
  /[A-Za-z0-9]Tests$/,
  /^(common|ios|macos|linux|android|jvm|js|wasm|native|desktop|integration|functional|unit|ui)(Unit|Instrumented)?Test$/,
]
const TEST_NAMES = [
  /\.(tests?|spec|e2e|cy)\.\w+$/i,
  /^(test_.*|conftest)\.py$/,
  /_test\.(py|go|rb|exs?|dart|cc|cpp|c|[jt]sx?)$/,
  /_spec\.rb$/,
  /^(jest|vitest)\.setup\.\w+$/,
  // The capital tells ATest.java from latest.java.
  /(Tests?|Spec)\.(java|kt|scala|groovy|cs|fs|vb|swift|php)$/,
]

/** `raw` is the path as written: norm() lowers the case on Windows, and ATest.java needs its capital. */
function isTestPath(path: string, raw: string, folder: string): boolean {
  const root = norm(folder, folder)
  if (!under(path, root, root)) return false
  const written = raw.split(/[\\/]/)
  const parts = path.slice(root.length + 1).split('/').map(part => written.find(name => name.toLowerCase() === part) ?? part)
  const name = parts.pop() ?? ''

  return parts.some(part => TEST_FOLDERS.some(pattern => pattern.test(part))) || TEST_NAMES.some(pattern => pattern.test(name))
}

/** Whether a file is a test, by its name and its folders below `folder`. */
export function isTestFile(path: string, folder: string): boolean {
  return isTestPath(norm(path, folder), path, folder)
}

/** Why this type may not change the file, or null when it may. */
function editVerdict(type: AgentType, raw: string, at: AgentAt): string | null {
  const path = placeOf(raw, at)
  if (MODE_LIST.test(path)) return MODE_REASON
  if (at.report !== '' && path === placeOf(at.report, at)) return null
  if (isInHandovers(path)) return AGENT_HANDOVER
  const isAllowed =
    type === 'implementer' ||
    (type === 'tester' && isTestPath(path, raw, at.folder)) ||
    (type === 'docs-writer' && /\.(md|txt)$/i.test(path))

  return isAllowed ? null : editReason(type)
}

// ---------- commands ----------

const GIT_LOOKS = new Set(LOOKS.split(', '))
/** Options before git's subcommand whose value is the next word. */
const GIT_VALUE_FLAGS = new Set(['-C', '--git-dir', '--work-tree', '--namespace'])
/** Options that make a looking subcommand write a file or run a program. */
const NOT_LOOKING = /^--(ou\w*(=|$)|ext-)/
const CAT_FILE_RUNS = /^--(te|fi(?!lter=))/
/** `-O` opens a program, also as `-lO`; -e and -f take the rest of the word, or the next one. */
const GREP_RUNS = /^--(op|textc)|^-[^-ef]*O/
/** Settings that make git run a program, unless it is a harmless one. */
const RUNS_PROGRAM =
  /^--config-env|^alias\.[^=]*=\s*!|^(core\.(pager|editor|sshcommand|fsmonitor|hookspath|askpass)|sequence\.editor|diff\.external|gpg\.program|(pager|credential)\..*|.*\.(textconv|command|cmd|driver|clean|smudge|process|helper))=(?!(true|false|cat)?$)/i
/** What may stand before git for an agent that only looks. */
const PAGER_OFF = /^(GIT_)?PAGER=(cat)?$/

const isCoder = (type: AgentType) => type === 'implementer' || type === 'tester'

function commandReason(type: AgentType): string {
  if (isCoder(type)) return CODER_GIT

  return type === 'git-agent' ? ONLY_GIT : ONLY_LOOKING
}

/** Whether a looking subcommand is given an option that makes it do more. */
function doesMore(subcommand: string, args: string[]): boolean {
  if (subcommand !== 'grep') {
    return args.some(arg => NOT_LOOKING.test(arg) || (subcommand === 'cat-file' && CAT_FILE_RUNS.test(arg)))
  }
  for (let at = 0; at < args.length && args[at] !== '--'; at++) {
    const arg = args[at] ?? ''
    if (GREP_RUNS.test(arg)) return true
    if (/^-[^-ef]*[ef]$/.test(arg)) at++
  }

  return false
}

function isGitAllowed(type: AgentType, args: string[]): boolean {
  const settings: string[] = []
  let at = 0
  for (; (args[at] ?? '').startsWith('-'); at++) {
    const flag = args[at] ?? ''
    if (flag === '-c') settings.push(args[++at] ?? '')
    else if (/^--(config-env|exec-path=)/.test(flag)) settings.push(flag)
    if (GIT_VALUE_FLAGS.has(flag) || flag === '--config-env') at++
  }
  const subcommand = args[at] ?? ''
  const isLooking = GIT_LOOKS.has(subcommand)
  if (isLooking && doesMore(subcommand, args.slice(at + 1))) return false
  if (type === 'git-agent') return !settings.some(setting => RUNS_PROGRAM.test(setting))
  if (settings.length > 0) return false

  return isLooking || args.slice(at).join(' ') === 'branch --show-current' || args.length === 0 || args.join(' ') === '--version'
}

const isVcAllowed = (type: AgentType, tool: string, args: string[]) =>
  type === 'git-agent' ||
  (isCoder(type) && (isReadOnlyVc(tool, args) || /^((-R|--repo)[ =]\S+ )?(pr|mr) diff\b/.test(args.join(' '))))

/** Where a script stands: what variables outside it name, and whether its output becomes part of another command. */
type Around = { vars: Map<string, string>; isSubstituted: boolean }
const NOTHING_AROUND: Around = { vars: new Map(), isSubstituted: false }

/** Why this type may not run the command, or null when it may. */
function commandVerdict(type: AgentType, raw: string, shell: Shell, around = NOTHING_AROUND): string | null {
  if (MODE_LIST.test(raw)) return MODE_REASON
  const script = readCommand(raw, shell)
  if (script !== null) return scriptVerdict(type, script, shell, around)

  // A quote that doesn't close may hide what follows, and a code in `$'…'` a name. With a full shell only git matters.
  return isCoder(type) && !/\b(git|gh|glab)\b|\$'[^']*\\/i.test(raw) ? null : UNREADABLE
}

const innerOf = (script: Script): Script[] => script.inner.flatMap(inner => [inner, ...innerOf(inner)])

function scriptVerdict(type: AgentType, script: Script, shell: Shell, around: Around): string | null {
  const reason = commandReason(type)
  if (!isCoder(type) && (script.writesFile || (shell === 'powershell' && callsMethod(script)))) return reason
  const vars = new Map([...around.vars, ...toolVariables(script.text)])
  for (const inner of script.inner) {
    const verdict = scriptVerdict(type, inner, shell, { vars, isSubstituted: true })
    if (verdict !== null) return verdict
  }
  const commands = commandsOf(script)
  const readers = new Map<string[], Shell>()
  for (const words of commands) {
    const { tool, at } = programOf(words, vars, isCoder(type))
    const args = words.slice(at + 1)
    if (SHELLS.has(tool)) {
      if (isEncoded(tool, args)) return UNREADABLE
      const hereString = args.indexOf('<<<')
      const given = wrappedCommand(tool, hereString === -1 ? args : args.slice(0, hereString))
      if (given === '' && !isCoder(type)) return reason
      if (given === '' || given.includes(SUBSTITUTED)) readers.set(words, shellOf(tool))
      const commandLine = given.trim() === SUBSTITUTED ? '' : given
      for (const command of [commandLine, ...(hereString === -1 ? [] : args.slice(hereString + 1))]) {
        const verdict = commandVerdict(type, command, shellOf(tool), { ...around, vars })
        if (verdict !== null) return verdict
      }
    } else if (tool === 'git') {
      // Without a subcommand of its own, `xargs git` takes that from its input.
      const isFed = words.slice(0, at).some(isXargs) && args.every(arg => arg.startsWith('-'))
      if (isFed || !isGitAllowed(type, args)) return reason
    } else if (tool === 'gh' || tool === 'glab') {
      if (!isVcAllowed(type, tool, args)) return reason
    } else if (!isCoder(type)) {
      if (isLooker(tool, words, at, shell, around.isSubstituted)) {
        if (isXargs(words[0] ?? '')) continue
      } else if (!['cd', 'set-location', ''].includes(tool)) {
        return reason
      }
    }
    // `xargs git log` or `GIT_EXTERNAL_DIFF=x git diff`: what stands before git counts too.
    const isOnlyLooking = !isCoder(type) && type !== 'git-agent'
    if (isOnlyLooking && words.slice(0, at).some(word => !PAGER_OFF.test(word))) return reason
  }
  // A shell without a command runs its input, and one given `"$(…)"` that output:
  // a here-document, or what the other commands print.
  const inner = innerOf(script)
  const others = [...commands.filter(words => !readers.has(words)), ...inner.flatMap(commandsOf)]
  const run = [
    ...[script, ...inner].flatMap(({ inputs }) => inputs),
    ...others.flatMap(words => [words.slice(1).join(' '), words.join(' ')]),
  ]
  for (const reader of new Set(readers.values())) {
    for (const command of run) {
      const verdict = commandVerdict(type, command, reader)
      if (verdict !== null) return verdict
    }
  }

  return null
}

// ---------- verdicts ----------

/** Why the master may not make this tool call, or null when it may. */
export function masterVerdict(tool: string, input: Record<string, unknown>, at: MasterAt): string | null {
  const pathOf = (raw: string) => placeOf(raw, at)
  if (tool === 'Read') return isMarkdown(pathOf(textOf(input.file_path))) ? null : MASTER_READS
  if (tool === 'Glob') return isMarkdownGlob(textOf(input.pattern)) ? null : MASTER_READS
  if (tool === 'Grep') {
    const path = pathOf(textOf(input.path))
    if (isMarkdown(path)) return null
    // A file is searched whatever the glob says. The master's own folder is none, whatever its name.
    const isInFile = isFile(path) && !under(pathOf(at.cwd), path, at.cwd)
    // ripgrep lets a glob override the type.
    const isMarkdownOnly = textOf(input.glob) ? isMarkdownGlob(textOf(input.glob)) : /^(md|markdown)$/i.test(textOf(input.type))
    return isMarkdownOnly && !isInFile ? null : MASTER_READS
  }
  if (tool === 'LSP' || tool === IDE_DIAGNOSTICS) return MASTER_READS
  if (EDIT_TOOLS.has(tool)) {
    const paths = editTargets(tool, input).map(raw => pathOf(raw ?? ''))
    if (!paths.every(isMarkdown)) return MASTER_EDITS
    return paths.some(path => isInHandovers(path) && !path.endsWith('/00-plan.md')) ? MASTER_HANDOVER : null
  }
  const isTerminal = tool.startsWith('mcp__terminal__') && tool !== READ_TERMINAL
  if (COMMAND_TOOLS.has(tool) || isTerminal || runsCode(tool, input)) return MASTER_RUNS
  if (tool === 'Workflow') return MASTER_AGENTS
  if (AGENT_TOOLS.has(tool)) {
    return typeOf(textOf(input.subagent_type)) !== null && !input.isolation ? null : MASTER_AGENTS
  }
  if (tool === 'SendMessage' || tool === APP_MESSAGE) {
    const to = textOf(tool === APP_MESSAGE ? input.session_id : input.to)
    const isKnown = to === at.ownMaster || (tool === 'SendMessage' && at.agents.includes(to))
    if (to !== '' && isKnown) return null

    return tool === 'SendMessage' ? MASTER_WRITES_TO : MASTER_SESSIONS
  }
  if (SESSION_STARTS.has(tool) || WORKTREE_TOOLS.has(tool)) return MASTER_SESSIONS
  if (tool === 'Skill' && MODE_SKILL.test(textOf(input.skill))) {
    return OWN_SKILL.test(textOf(input.skill)) && String(input.args ?? '').trim() === '' ? null : MODE_REASON
  }

  return isCodeHost(tool) ? CODE_HOST : null
}

/** Why an agent of this type may not make this tool call, or null when it may. */
export function agentVerdict(type: AgentType, tool: string, input: Record<string, unknown>, at: AgentAt): string | null {
  if (AGENT_TOOLS.has(tool) || tool === 'Workflow') return AGENT_STARTS
  if (tool === 'AskUserQuestion') return AGENT_ASKS
  if (tool === 'SendMessage' || tool === APP_MESSAGE || SESSION_STARTS.has(tool)) return AGENT_WRITES_TO
  if (tool === 'Skill' && MODE_SKILL.test(textOf(input.skill))) return MODE_REASON
  if (EDIT_TOOLS.has(tool)) {
    return editTargets(tool, input).map(raw => editVerdict(type, raw ?? '', at)).find(verdict => verdict !== null) ?? null
  }
  const shells = COMMAND_TOOLS.get(tool)
  if (shells) return shells.map(shell => commandVerdict(type, textOf(input.command), shell)).find(verdict => verdict !== null) ?? null
  if (runsCode(tool, input)) return isCoder(type) ? null : commandReason(type)
  if (type === 'git-agent' || tool === PR_STATUS) return null
  if (WORKTREE_TOOLS.has(tool)) return AGENT_WORKTREE

  return isCodeHost(tool) ? CODE_HOST : null
}
