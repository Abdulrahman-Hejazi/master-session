// The master agent mode's rules, as pure functions: what its master and each of
// the eight agent types may do. They refuse the usual ways out of a job and are
// no sandbox. Master session's own rules are in guard.ts.
import type { AgentType } from '../types'
import {
  EDIT_TOOLS,
  SHELL_TOOLS,
  WRAPPERS,
  editTargets,
  isReadOnlyVc,
  norm,
  segments,
  toolOf,
  toolVariables,
  under,
} from './guard'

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

const LOOKS = 'status, log, diff, show, blame, ls-files'

const MASTER_READS =
  "Master agent: the master doesn't open code. Give this to an explorer or an analyst; " +
  'the master reads .md files and searches them with a glob such as `**/*.md`.'
const MASTER_EDITS = 'Master agent: the master changes only .md files. Give code to an implementer and tests to a tester.'
const MASTER_HANDOVER =
  "Master agent: a handover file is changed only by the agent it belongs to. Write in the request's 00-plan.md, or ask that agent."
const MASTER_RUNS =
  'Master agent: the master runs no commands. Give builds and scripts to an implementer, tests to a tester and git to the git agent.'
const MASTER_AGENTS =
  `Master agent: the master starts only its own types, on this computer. Use one of ${TYPES.map(type => `master-session:${type}`).join(', ')}.`
const MASTER_SESSIONS =
  'Master agent: the master writes only to its agents and its own master, and starts no sessions or worktrees. Give the work to one of its agents.'
const MODE_REASON = "Master agent: only the user turns a mode on or off. Leave the modes' skills and lists of sessions to them."
const CODE_HOST = "Master agent: a code host's connector is for the git agent only. Leave this to the git agent."

const AGENT_STARTS =
  'Master agent: agents start no agents of their own. Say under Next in your handover file which type should do it; the master starts it.'
const AGENT_ASKS = "Master agent: agents don't ask the user. Put it under Open questions in your handover file; the master asks."
const AGENT_WRITES_TO =
  'Master agent: agents start no sessions and write to nobody. Put it in your handover file; the master passes it on.'
const AGENT_WORKTREE = 'Master agent: worktrees are made by the git agent. Work in the folder your brief names.'
const AGENT_HANDOVER =
  'Master agent: in docs/master-agent an agent writes only its own handover file, the one its brief names. The rest is left to the master and the other agents.'

const ONLY_LOOKING =
  `Master agent: this agent runs only cd and git that looks (${LOOKS}), with no pipe, \`-c\` or output to a file. ` +
  'An implementer or a tester runs the rest, and the git agent changes git.'
const ONLY_GIT =
  'Master agent: the git agent runs only cd, git, gh and glab, with no pipe, no output to a file and no git setting that runs a program. ' +
  'An implementer or a tester runs the rest.'
const CODER_GIT =
  `Master agent: with git this agent only looks (${LOOKS}, without \`-c\` or --output), and so with gh and glab. Leave the rest to the git agent.`
const HIDDEN = "Master agent: an encoded command can't be checked. Write it out, and leave changes in git to the git agent."

const editReason = (type: AgentType) => {
  if (type === 'tester') return "Master agent: a tester changes only test files, in its brief's folder. Leave other code to an implementer."
  if (type === 'docs-writer') return 'Master agent: a docs writer changes only .md and .txt files. Leave code to an implementer.'

  return (
    'Master agent: this agent changes no file but its own handover file. ' +
    'Leave code to an implementer, tests to a tester and docs to a docs writer.'
  )
}

// ---------- tools ----------

const AGENT_TOOLS = new Set(['Agent', 'Task'])
const APP_MESSAGE = 'mcp__ccd_session_mgmt__send_message'
const SESSION_STARTS = new Set(['mcp__ccd_session__start_session', 'mcp__ccd_session__hand_off_to_session'])
const READ_TERMINAL = 'mcp__terminal__read_terminal'
/** Tools that run the `command` they are given. */
const COMMAND_TOOLS = new Set([...SHELL_TOOLS, 'Monitor', 'mcp__terminal__run_in_terminal'])
/** The skill of either mode, also when copied into the user's own skills. */
const MODE_SKILL = /\bmaster-(agent|session)\b/i
const OWN_SKILL = /^(master-session:)?master-agent$/
/** The lists of sessions in either mode. */
const MODE_LIST = /master-(agents|sessions)\.txt/i

/** With a name it starts a server; with a url it only opens a page. */
const startsServer = (tool: string, input: Record<string, unknown>) =>
  tool === 'mcp__Claude_Browser__preview_start' && input.name !== undefined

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

  return /github|gitlab|bitbucket/i.test(server) || CODE_HOST_TOOLS.has(name)
}

// ---------- files ----------

const textOf = (value: unknown) => (typeof value === 'string' ? value : '')

const isMarkdown = (path: string) => /\.md$/i.test(path)

/** `path` is one that norm() gave. */
const isInHandovers = (path: string) => path.includes('/docs/master-agent/')

/** Whether every file a glob finds is Markdown: `{*.ts,*.md}`, `*.ts *.md` and `!*.md` are not such globs. */
const isMarkdownGlob = (glob: string) => /^[^!\s,{}]+\.md$/i.test(glob.replace(/\{[^{}]*\}/g, '_'))

/** Folders that hold tests, in lower case. */
const TEST_FOLDER =
  /^(tests?|spec|__tests__|__mocks__|__snapshots__|e2e|testdata|androidtest|integrationtest|testfixtures|.+\.(unit|integration|functional|e2e)?tests?)$/
const TEST_NAMES = [
  /\.(test|spec|e2e|cy)\.\w+$/i,
  /^(test_.*|conftest)\.py$/,
  /_test\.(py|go|rb|exs?|dart|cc|cpp|c)$/,
  /_spec\.rb$/,
  // The capital tells ATest.java from latest.java.
  /(Tests?|Spec)\.(java|kt|scala|groovy|cs|fs|vb|swift|php)$/,
]

/** `name` is the file's name as written: norm() lowers the case on Windows, and ATest.java needs its capital. */
function isTestPath(path: string, name: string, folder: string): boolean {
  const root = norm(folder, folder)
  if (!under(path, root, root)) return false
  const folders = path.slice(root.length + 1).split('/').slice(0, -1)

  return folders.some(part => TEST_FOLDER.test(part.toLowerCase())) || TEST_NAMES.some(pattern => pattern.test(name))
}

const nameOf = (path: string) => path.replace(/\\/g, '/').split('/').pop() ?? ''

/** Whether a file is a test, by its name and its folders below `folder`. */
export function isTestFile(path: string, folder: string): boolean {
  return isTestPath(norm(path, folder), nameOf(path), folder)
}

/** Why this type may not change the file, or null when it may. */
function editVerdict(type: AgentType, raw: string, at: AgentAt): string | null {
  const path = norm(raw, at.cwd, at.home)
  if (MODE_LIST.test(path)) return MODE_REASON
  if (at.report !== '' && path === norm(at.report, at.cwd, at.home)) return null
  if (isInHandovers(path)) return AGENT_HANDOVER
  const isAllowed =
    type === 'implementer' ||
    (type === 'tester' && isTestPath(path, nameOf(raw), at.folder)) ||
    (type === 'docs-writer' && /\.(md|txt)$/i.test(path))

  return isAllowed ? null : editReason(type)
}

// ---------- commands ----------

const GIT_LOOKS = new Set(LOOKS.split(', '))
/** Options before git's subcommand whose value is the next word. */
const GIT_VALUE_FLAGS = new Set(['-C', '--git-dir', '--work-tree', '--namespace'])
/** Options that make a looking subcommand write a file or run a program. */
const NOT_LOOKING = /^--(ou\w*(=|$)|ext-)/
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

/** Whether the text around a here-document goes to a shell, which runs it. */
const RUNS_TEXT = new RegExp(`(^|[;|&(])\\s*([^\\s;|&(]*[\\\\/])?(${[...WRAPPERS].join('|')})(\\.exe)?\\b`, 'i')

/** Drops here-documents and PowerShell here-strings, such as a commit message: they are text, unless a shell runs them. */
function withoutTexts(command: string): string {
  const isRun = (text: string, offset: number, rest: string, body: string, isLiteral: boolean) => {
    const before = text.slice(0, offset).split('\n').pop() ?? ''
    return RUNS_TEXT.test(before) || RUNS_TEXT.test(rest) || (!isLiteral && /\$\(|`/.test(body))
  }

  return command
    .replace(/@(["'])[ \t]*\r?\n([\s\S]*?)\n\1@/g, (whole, quote: string, body: string, offset: number, text: string) =>
      isRun(text, offset, '', body, quote === "'") ? whole : "''",
    )
    .replace(
      /(?:\bcat\s*)?(?<!<)<<-?[ \t]*(["']?)(\w+)\1([^\n]*)\n([\s\S]*?\n)?[ \t]*\2(?=[\s)"]|$)/g,
      (whole, quote: string, _end: string, rest: string, body: string | undefined, offset: number, text: string) =>
        isRun(text, offset, rest, body ?? '', quote !== '') ? whole : rest,
    )
}

/** The command without what segments() would split wrongly, and without redirections that write no file. */
function plain(command: string): string {
  return withoutTexts(command)
    .replace(/(\s)[\\`]\r?\n/g, '$1')
    .replace(/([@^])\{([^{}\s]*)\}/g, '$1$2')
    .replace(/(?:&|\*|\d+)?>>?\s*(?:&\d+|&-|\/dev\/null|\$null|nul)(?=[\s;|&)"'`]|$)/gi, ' ')
}

/** The commands in `$(…)` between double quotes, which segments() takes for text. */
function quotedCommands(command: string): string[] {
  const found: string[] = []
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? ''
    if (quote === '"' && ch === '$' && command[i + 1] === '(') {
      const start = i + 2
      let depth = 1
      for (i = start; i < command.length; i++) {
        if (command[i] === '(') depth++
        else if (command[i] === ')' && --depth === 0) break
      }
      found.push(command.slice(start, i))
    } else if (quote !== '') {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    }
  }

  return found
}

const writesFile = (command: string) => command.replace(/"[^"]*"|'[^']*'/g, '').includes('>')

/** The command a shell or `eval` is given: its arguments without the leading flags. */
function wrapped(args: string[]): string {
  let at = 0
  while (/^(-|\/[a-z]{1,2}(:|$))/i.test(args[at] ?? '')) {
    const flag = (args[at++] ?? '').toLowerCase()
    // -c, -lc, -Command and its prefixes, /c and /k: the command follows.
    if (/^-[a-z]*c$|^-com?m?a?n?d?$|^\/[ck]$/.test(flag)) break
    if (/^-(o|ep|ex\w*|w|windowstyle|wd|workingdirectory)$/.test(flag)) at++
  }

  return args.slice(at).join(' ')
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
  const isLooking = GIT_LOOKS.has(args[at] ?? '')
  if (isLooking && args.slice(at + 1).some(arg => NOT_LOOKING.test(arg))) return false
  if (type === 'git-agent') return !settings.some(setting => RUNS_PROGRAM.test(setting))

  return isLooking && settings.length === 0
}

/** Why this type may not run the command, or null when it may. */
function commandVerdict(type: AgentType, raw: string): string | null {
  if (MODE_LIST.test(raw)) return MODE_REASON
  const reason = commandReason(type)
  const command = plain(raw)
  if (!isCoder(type) && writesFile(command)) return reason
  for (const inner of quotedCommands(command)) {
    const verdict = commandVerdict(type, inner)
    if (verdict !== null) return verdict
  }
  const vars = toolVariables(command)
  for (const words of segments(command)) {
    const { tool, at } = toolOf(words, vars)
    const args = words.slice(at + 1)
    if (WRAPPERS.has(tool)) {
      if (/^(pwsh|powershell)$/.test(tool) && args.some(arg => /^-(ec?|en[a-z]*)$/i.test(arg))) return HIDDEN
      const inner = wrapped(args)
      if (inner === '' && !isCoder(type)) return reason
      const verdict = commandVerdict(type, inner)
      if (verdict !== null) return verdict
    } else if (tool === 'git') {
      if (!isGitAllowed(type, args)) return reason
    } else if (tool === 'gh' || tool === 'glab') {
      if (type !== 'git-agent' && !(isCoder(type) && isReadOnlyVc(tool, args))) return reason
    } else if (!isCoder(type) && tool !== 'cd' && tool !== '') {
      return reason
    }
    // `xargs git log` or `GIT_EXTERNAL_DIFF=x git diff`: what stands before git counts too.
    const isOnlyLooking = !isCoder(type) && type !== 'git-agent'
    if (isOnlyLooking && words.slice(0, at).some(word => !PAGER_OFF.test(word))) return reason
  }

  return null
}

// ---------- verdicts ----------

/** Why the master may not make this tool call, or null when it may. */
export function masterVerdict(tool: string, input: Record<string, unknown>, at: MasterAt): string | null {
  const pathOf = (raw: string) => norm(raw, at.cwd, at.home)
  if (tool === 'Read') return isMarkdown(pathOf(textOf(input.file_path))) ? null : MASTER_READS
  if (tool === 'Glob') return isMarkdownGlob(textOf(input.pattern)) ? null : MASTER_READS
  if (tool === 'Grep') {
    const path = pathOf(textOf(input.path))
    if (isMarkdown(path)) return null
    // A file is searched whatever the glob says. A name with a dot is taken for a file, unless the master is in it.
    const isFile = /[^/]\.[^/]+$/.test(path) && !under(pathOf(at.cwd), path, at.cwd)
    // ripgrep lets a glob override the type.
    const isMarkdownOnly = textOf(input.glob) ? isMarkdownGlob(textOf(input.glob)) : /^(md|markdown)$/i.test(textOf(input.type))
    return isMarkdownOnly && !isFile ? null : MASTER_READS
  }
  if (tool === 'LSP') return MASTER_READS
  if (EDIT_TOOLS.has(tool)) {
    const paths = editTargets(tool, input).map(raw => pathOf(raw ?? ''))
    if (!paths.every(isMarkdown)) return MASTER_EDITS
    return paths.some(path => isInHandovers(path) && !path.endsWith('/00-plan.md')) ? MASTER_HANDOVER : null
  }
  const isTerminal = tool.startsWith('mcp__terminal__') && tool !== READ_TERMINAL
  if (COMMAND_TOOLS.has(tool) || isTerminal || startsServer(tool, input)) return MASTER_RUNS
  if (tool === 'Workflow') return MASTER_AGENTS
  if (AGENT_TOOLS.has(tool)) {
    return typeOf(textOf(input.subagent_type)) !== null && input.isolation !== 'remote' ? null : MASTER_AGENTS
  }
  if (tool === 'SendMessage' || tool === APP_MESSAGE) {
    const to = textOf(tool === APP_MESSAGE ? input.session_id : input.to)
    const isKnown = to === at.ownMaster || (tool === 'SendMessage' && at.agents.includes(to))
    return to !== '' && isKnown ? null : MASTER_SESSIONS
  }
  if (SESSION_STARTS.has(tool) || tool === 'EnterWorktree') return MASTER_SESSIONS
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
  if (COMMAND_TOOLS.has(tool)) return commandVerdict(type, textOf(input.command))
  if (startsServer(tool, input)) return isCoder(type) ? null : commandReason(type)
  if (type === 'git-agent') return null
  if (tool === 'EnterWorktree') return AGENT_WORKTREE

  return isCodeHost(tool) ? CODE_HOST : null
}
