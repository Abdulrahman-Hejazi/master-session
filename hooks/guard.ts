// The master-session guard's rules, as pure functions: what a session
// registered as the master may edit, read, search and run. The hooks in
// register.tsx do the I/O (registry file, session id, folders) and call these.
// Sub-sessions and every other session are never checked.

/** Registry lines older than this are dropped. */
export const MAX_AGE_DAYS = 30
export const REGISTER_CMD = 'echo master-session-register'
const SESSION_ID = /^[A-Za-z0-9_-]{8,128}$/

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const DOC_EXTS = ['.md', '.markdown', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.pdf']

export const EDIT_REASON =
  'Master session: code edits are blocked here. Route this to the owning sub-session ' +
  '(master-session skill, section 3) or write the plan as Markdown under docs/. Do not ' +
  "try another way. If this session shouldn't be the master, tell the user: only they can " +
  'hand the role back.'
export const ANALYSIS_REASON =
  'Master session: reading or searching code is blocked here. Route the question to the ' +
  'owning sub-session (master-session skill, sections 1 and 3); do not try another way. ' +
  'Docs (.md/.txt), memory, notes and session reports are still readable.'
export const NO_GIT_REASON =
  "Master session: git and graphify are blocked here (the master doesn't inspect repos). " +
  'Ask the owning sub-session instead (master-session skill, sections 1 and 3).'
export const VC_WRITE_REASON =
  'Master session: glab and gh are read-only here. Looking is fine (an MR/PR, its ' +
  'comments, a pipeline or issue: view, list, status, checks, or a GET api call that ' +
  "doesn't return code); acting (posting, approving, merging, pushing, closing, creating), " +
  'diffs and file contents belong to the owning sub-session (master-session skill, section 1).'

// ---------- registry ----------

/** Registry text → id → yyyy-mm-dd, dropping malformed and stale lines. */
export function parseRegistry(text: string, today: string): Map<string, string> {
  const cutoff = addDays(today, -MAX_AGE_DAYS)
  const entries = new Map<string, string>()
  for (const line of text.split('\n')) {
    const [id = '', day = ''] = line.trim().split('\t')
    if (SESSION_ID.test(id) && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= cutoff) entries.set(id, day)
  }

  return entries
}

export function formatRegistry(entries: Map<string, string>): string {
  return [...entries]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, day]) => `${id}\t${day}\n`)
    .join('')
}

export const isSessionId = (id: string) => SESSION_ID.test(id)

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

function addDays(day: string, days: number): string {
  return dayOf(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)
}

// ---------- paths ----------

/** Where the master may write, read and search freely. */
export type Folders = {
  cwd: string
  /** The user's home folder, for `~/` paths. */
  home?: string
  /** ~/.claude, or CLAUDE_CONFIG_DIR */
  claudeDir: string
  /** Claude's own data and temp folders: read and searched freely. */
  supportDirs: string[]
  /** <TEMP>/claude: written freely (session scratchpads). */
  scratchDirs: string[]
}

/** An absolute, normalised path: forward slashes, no `.`/`..`, lowercase on Windows. */
export function norm(raw: string, cwd: string, home?: string): string {
  let path = raw.replace(/\\/g, '/')
  if (home && (path === '~' || path.startsWith('~/'))) path = `${home.replace(/\\/g, '/')}${path.slice(1)}`
  // Git Bash spells C:/x as /c/x.
  path = path.replace(/^\/([A-Za-z])(\/|$)/, '$1:/')
  const isAbsolute = /^[A-Za-z]:\//.test(path) || path.startsWith('/')
  if (!isAbsolute) path = `${cwd.replace(/\\/g, '/')}/${path}`
  const isWindows = /^[A-Za-z]:\//.test(path)
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  const joined = isWindows ? parts.join('/') : `/${parts.join('/')}`

  return isWindows ? joined.toLowerCase() : joined
}

export function under(path: string, root: string, cwd: string): boolean {
  const base = norm(root, cwd)

  return path === base || path.startsWith(`${base}/`)
}

const extOf = (path: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')

  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** Edit/Write: Markdown under docs/ or memory, the shared notes folder, scratchpads. */
export function isWritable(raw: string | undefined, f: Folders): boolean {
  if (!raw) return false
  const path = norm(raw, f.cwd, f.home)
  const isMd = extOf(path) === '.md'
  if (isMd && under(path, `${f.cwd}/docs`, f.cwd)) return true
  const projects = norm(`${f.claudeDir}/projects`, f.cwd)
  if (isMd && under(path, projects, f.cwd)) {
    const rest = path.slice(projects.length + 1).split('/')
    if (rest.length >= 3 && rest[1] === 'memory') return true
  }
  const isNote = ['.md', '.txt'].includes(extOf(path))
  if (isNote && path.split('/').includes('side-session-notes')) return true

  return f.scratchDirs.some(dir => under(path, dir, f.cwd))
}

/** Read: doc-type files anywhere, anything under Claude's own folders. */
export function isReadable(raw: string | undefined, f: Folders): boolean {
  if (!raw) return false
  const path = norm(raw, f.cwd, f.home)
  if (DOC_EXTS.includes(extOf(path))) return true

  return f.supportDirs.some(dir => under(path, dir, f.cwd))
}

/** Grep globs that keep a search to docs; anything cleverer (`!*.md`, `{*.ts,*.md}`) is not one. */
const DOC_GLOBS = new Set(['*.md', '**/*.md', '*.txt', '**/*.txt', '*.{md,txt}', '**/*.{md,txt}'])

/** Grep: limited to .md/.txt, or inside docs/ or Claude's own folders. */
export function isSearchable(
  input: { path?: unknown; glob?: unknown; type?: unknown },
  f: Folders,
  /** What the path is on disk, when the caller could tell; else guessed from its extension. */
  kind?: 'file' | 'dir',
): boolean {
  const path = norm(typeof input.path === 'string' && input.path ? input.path : f.cwd, f.cwd, f.home)
  if ([...f.supportDirs, `${f.cwd}/docs`].some(dir => under(path, dir, f.cwd))) return true
  // A file named outright is searched whatever the glob or type says: only a doc file passes.
  const ext = extOf(path)
  if (kind === 'file' || (kind === undefined && ext !== '')) return DOC_EXTS.includes(ext)
  // ripgrep lets a matching glob override the type, so a glob alone decides.
  const glob = typeof input.glob === 'string' ? input.glob.toLowerCase() : ''
  if (glob !== '') return DOC_GLOBS.has(glob)

  return typeof input.type === 'string' && ['md', 'markdown', 'txt'].includes(input.type.toLowerCase())
}

/** The file paths an edit tool's call writes. */
export function editTargets(tool: string, input: Record<string, unknown>): (string | undefined)[] {
  const str = (value: unknown) => (typeof value === 'string' ? value : undefined)
  if (tool === 'NotebookEdit') return [str(input.notebook_path)]
  const paths = [str(input.file_path)]
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      const path = edit && typeof edit === 'object' ? str((edit as Record<string, unknown>).file_path) : undefined
      if (path) paths.push(path)
    }
  }

  return paths
}

// ---------- shell commands ----------

/** Looking only: `<tool> <group> <action>` pairs the master may run. */
const READ_ONLY: Record<string, Record<string, string[]>> = {
  glab: {
    mr: ['view', 'list', 'approvers'],
    ci: ['status', 'view', 'list', 'get', 'trace'],
    pipeline: ['status', 'view', 'list', 'get'],
    issue: ['view', 'list'],
    repo: ['view', 'list'],
    release: ['view', 'list'],
    label: ['list'],
    auth: ['status'],
  },
  gh: {
    pr: ['view', 'list', 'checks', 'status'],
    run: ['view', 'list', 'watch'],
    label: ['list'],
    workflow: ['view', 'list'],
    issue: ['view', 'list', 'status'],
    repo: ['view', 'list'],
    release: ['view', 'list'],
    search: ['prs', 'issues', 'repos'],
    auth: ['status'],
  },
}
/** Commands that are a whole read on their own (`gh status`). */
const READ_ONLY_TOP = new Set(['', 'help', 'version', 'status'])
/** Flags that take a value before the subcommand (`gh -R owner/repo pr view`). */
const VALUE_FLAGS = new Set(['-R', '--repo'])
/** API paths that hand back code, a diff or a file's contents. */
const API_CODE_PATH =
  /(^|\/)(contents|files|raw|raw_diffs|diff|diffs|changes|compare|blobs|archive|tarball|zipball)(\/|\?|$)|\.(diff|patch)(\?|$)|(?<!repository)\/commits\/[^/?]+(\?|$)|\/versions\/\d+|(^|\/)search\/code|scope=blobs/i
/** Words that may stand before the command itself in a shell segment. */
const PREFIX_WORDS = new Set([
  'do', 'then', 'else', 'if', 'while', 'until', 'time', 'sudo', 'exec', 'xargs', 'nohup', 'command', 'env',
  'timeout', 'nice', 'npx', 'bunx', 'uvx', 'pipx', '!', '{', '&',
])
/** Shells and `eval`: the command they run is in their arguments. */
export const WRAPPERS = new Set(['sh', 'bash', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd', 'eval', 'iex', 'invoke-expression'])
/** The registry of masters and the settings that load the plugin: only the user changes them. */
const REGISTRY_FILE =
  /master-sessions\.txt|settings(\.local)?\.json|\.claude[\\/]+plugins|\bplugins?\s+(disable|uninstall|remove|rm)\b/i
export const REGISTRY_REASON =
  'Master session: the master-session registry, Claude settings and plugins are changed only by ' +
  'the user (`/master-session:master-session off` hands the role back). Leave them alone.'
export const HIDDEN_REASON =
  "Master session: an encoded command can't be checked, so it is blocked here. Write the command out."

/** Splits a command line into its simple commands, honouring quotes. */
export function segments(command: string): string[][] {
  const out: string[][] = []
  let words: string[] = []
  let word = ''
  let hasWord = false
  let quote: '"' | "'" | null = null
  const endWord = () => {
    if (hasWord) words.push(word)
    word = ''
    hasWord = false
  }
  const endSegment = () => {
    endWord()
    if (words.length > 0) out.push(words)
    words = []
  }
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? ''
    if (quote !== null) {
      if (ch === quote) quote = null
      else word += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasWord = true
    } else if (';|&\n()`{}'.includes(ch)) {
      endSegment()
    } else if (ch === '$' && command[i + 1] === '{') {
      // `${name}` is the variable `$name`, not a `{ … }` block.
      const close = command.indexOf('}', i + 2)
      if (close === -1) {
        word += ch
      } else {
        word += `$${command.slice(i + 2, close)}`
        i = close
      }
      hasWord = true
    } else if (ch === '$' && command[i + 1] === '(') {
      endSegment()
      i++
    } else if (/\s/.test(ch)) {
      endWord()
    } else {
      word += ch
      hasWord = true
    }
  }
  endSegment()

  return out
}

/** The tool a segment runs: its first real word, as a bare lower-case name. */
export function toolOf(words: string[], vars: Map<string, string>): { tool: string; at: number } {
  let at = 0
  let afterPrefix = false
  for (; at < words.length; at++) {
    const word = words[at] ?? ''
    if (PREFIX_WORDS.has(word)) afterPrefix = true
    // Flags and numbers after a prefix word: `xargs -n1 gh`, `timeout 5 git`.
    else if (afterPrefix && (word.startsWith('-') || /^\d+[smhd]?$/.test(word))) continue
    else if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) break
  }
  let first = words[at] ?? ''
  // `$out = git log` runs what follows the `=`; `$gh = "…gh.exe"` names gh and runs nothing
  // (bare gh with no arguments counts as looking).
  if (first.startsWith('$') && words[at + 1] === '=') {
    if (words.length <= at + 2) return { tool: '', at }
    const inner = toolOf(words.slice(at + 2), vars)
    return { tool: inner.tool, at: inner.at + at + 2 }
  }
  // `command -v git` only asks where git is.
  if (words[at - 1] === '-v' || words[at - 1] === '-V') {
    if (words[at - 2] === 'command') return { tool: '', at }
  }
  if (first.startsWith('$')) first = vars.get(first.slice(1).toLowerCase()) ?? first
  // A name defined earlier in the command (`alias g=git`, `Set-Alias g git`).
  else first = vars.get(first.toLowerCase()) ?? first
  const name = first.replace(/\\/g, '/').split('/').pop() ?? ''

  return { tool: name.toLowerCase().replace(/\.(exe|cmd|bat)$/, ''), at }
}

/** `$gh = "C:/…/gh.exe"` or `GH=/usr/bin/gh`: variables naming a tool. */
export function toolVariables(command: string): Map<string, string> {
  const vars = new Map<string, string>()
  for (const match of command.matchAll(/\$?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'\n;]+?\.(?:exe|cmd))["']?(?=\s|;|$)/gi)) {
    vars.set((match[1] ?? '').toLowerCase(), match[2] ?? '')
  }
  // `g=git`, `$g = 'gh'`, `alias g=git`: a bare tool name, at the start of a command.
  const bare = /(?:^|[;&|\n({]|\balias)\s*\$?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([A-Za-z0-9_.-]+)["']?(?=\s|;|$)/g
  for (const match of command.matchAll(bare)) {
    const name = (match[1] ?? '').toLowerCase()
    if (!vars.has(name)) vars.set(name, match[2] ?? '')
  }
  // `Set-Alias g git`, `New-Alias -Name g -Value git`.
  const alias = /\b(?:set|new)-alias\s+(?:-name\s+)?["']?([^\s"';]+)["']?\s+(?:-value\s+)?["']?([^\s"';]+)/gi
  for (const match of command.matchAll(alias)) {
    vars.set((match[1] ?? '').toLowerCase(), match[2] ?? '')
  }

  return vars
}

function isReadOnlyApi(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (/^-[fF]/.test(arg) || /^--(field|raw-field|input)(=|$)/.test(arg)) return false
    const method = arg === '-X' || arg === '--method' ? args[i + 1] : /^(?:-X|--method=)(.+)$/.exec(arg)?.[1]
    if (method !== undefined && method.toUpperCase() !== 'GET') return false
    // `-H Accept: application/vnd.github.diff` asks a read for a diff.
    const header = arg === '-H' || arg === '--header' ? args[i + 1] : /^(?:-H|--header=)(.+)$/.exec(arg)?.[1]
    if (header !== undefined && /diff|patch|raw/i.test(header)) return false
    if (!arg.startsWith('-') && API_CODE_PATH.test(arg)) return false
  }

  return true
}

/** Whether one glab/gh invocation (its words after the tool) only looks. */
export function isReadOnlyVc(tool: string, allArgs: string[]): boolean {
  // Redirections (`2>`, `>out.txt`) are the shell's, not the tool's.
  const args = allArgs.filter(arg => !/^\d*[<>]/.test(arg))
  // `glab release create --help`: help, at the end, with no other flag that could take it as a value.
  const last = args[args.length - 1]
  if ((last === '--help' || last === '-h') && args.slice(0, -1).every(arg => !arg.startsWith('-'))) return true
  const words: string[] = []
  for (let i = 0; i < args.length && words.length < 2; i++) {
    const arg = args[i] ?? ''
    if (VALUE_FLAGS.has(arg)) i++
    else if (arg === '--version') return true
    else if (!arg.startsWith('-')) words.push(arg)
  }
  const [group = '', action = ''] = words
  if (group === 'api') return isReadOnlyApi(args.slice(args.indexOf('api') + 1))
  if (READ_ONLY_TOP.has(group) && action === '') return true

  return READ_ONLY[tool]?.[group]?.includes(action) === true
}

/** Why the master may not run this shell command, or null when it may. */
export function shellVerdict(command: string, depth = 0): string | null {
  if (REGISTRY_FILE.test(command)) return REGISTRY_REASON
  const vars = toolVariables(command)
  for (const words of segments(command)) {
    const { tool, at } = toolOf(words, vars)
    if (tool === 'git' || tool === 'graphify') return NO_GIT_REASON
    if ((tool === 'gh' || tool === 'glab') && !isReadOnlyVc(tool, words.slice(at + 1))) return VC_WRITE_REASON
    // `bash -c "git log"`, `cmd /c …`, `eval …`: check the command they carry.
    if (WRAPPERS.has(tool) && depth < 3) {
      const rest = words.slice(at + 1)
      const isPowerShell = tool === 'pwsh' || tool === 'powershell'
      // An encoded PowerShell command can't be read, so it can't be checked. PowerShell takes
      // any prefix of -EncodedCommand (`-e`, `-enc`, `-EncodedComm`) and `-ec`.
      const isEncoded = (word: string) => {
        const name = word.startsWith('-') ? word.slice(1).toLowerCase() : ''
        return name === 'ec' || (name !== '' && 'encodedcommand'.startsWith(name))
      }
      if (isPowerShell && rest.some(isEncoded)) return HIDDEN_REASON
      // The command follows -c/-lc (shells), -Command or a prefix of it, or /c, /k (cmd).
      const commandFlag = rest.findIndex(word =>
        isPowerShell ? /^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i.test(word) : /^-[A-Za-z]*c$|^\/[ck]$/i.test(word),
      )
      let start = commandFlag + 1
      if (commandFlag === -1) {
        // No command flag: drop the wrapper's own leading flags (`powershell -NoProfile git log`).
        start = 0
        while (start < rest.length && /^(-|\/[A-Za-z]{1,2}$)/.test(rest[start] ?? '')) {
          const flag = (rest[start] ?? '').toLowerCase()
          start += /^-(executionpolicy|ep|windowstyle|w|file|f|configurationname|workingdirectory|wd|o)$/.test(flag) ? 2 : 1
        }
      }
      const inner = rest.slice(start).join(' ')
      const verdict = inner ? shellVerdict(inner, depth + 1) : null
      if (verdict !== null) return verdict
    }
  }

  return null
}

/** Why the master may not make this tool call, or null when it may. */
export function toolVerdict(
  tool: string,
  input: Record<string, unknown>,
  f: Folders,
  /** For Grep: whether its path is a file or a folder on disk, when known. */
  pathKind?: 'file' | 'dir',
): string | null {
  // The skill's `off` is the user's to run: the model may not hand the role back itself.
  if (tool === 'Skill' && /master-session/i.test(String(input.skill ?? '')) && /^\s*off\b/i.test(String(input.args ?? ''))) {
    return REGISTRY_REASON
  }
  if (SHELL_TOOLS.has(tool)) return shellVerdict(typeof input.command === 'string' ? input.command : '')
  if (EDIT_TOOLS.has(tool)) {
    const targets = editTargets(tool, input)
    const blocked = targets.findIndex(path => !isWritable(path, f))
    return blocked === -1 ? null : `${EDIT_REASON} (blocked path: ${targets[blocked] ?? 'none given'})`
  }
  if (tool === 'Read') {
    const path = typeof input.file_path === 'string' ? input.file_path : undefined
    return isReadable(path, f) ? null : `${ANALYSIS_REASON} (blocked path: ${path})`
  }
  if (tool === 'Grep') return isSearchable(input, f, pathKind) ? null : ANALYSIS_REASON

  return null
}
