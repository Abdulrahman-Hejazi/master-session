// Reads a shell command for the master agent mode's rules (crew-guard.ts): which
// programs it runs, through quotes, comments, here-documents and other programs.
// It covers the usual spellings and is no shell. Not seen: what a script, an
// alias of several words, `find -exec`, `env -S`, `ssh`, `docker`, `su -c` or a
// variable's value runs, a redirection written before the command, and a program
// named by a substitution.
import { WRAPPERS, segments, toolOf } from './guard'

export type Shell = 'sh' | 'powershell'

/** A command as segments() can split it: comments are gone and all quoted text is in single quotes. */
export type Script = {
  text: string
  /** Whether output goes to a file; `2>&1` and `2>/dev/null` don't count. */
  writesFile: boolean
  /** Here-documents: text, unless a shell reads it. */
  inputs: string[]
  /** The commands whose output stands in a word: in `$(…)`, in backticks and, for PowerShell, in an argument's `(…)`. */
  inner: Script[]
}

const HERE_DOCUMENT = /<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&()<>'"\\]+))/y
/** `{a,b}`, `{}` and the braces in `HEAD@{1}`: part of a word, not a block. */
const BRACES = /\{[^{}\s;|&"'`()$]*\}/y
const VARIABLE = /\$\{[^}]*\}/y
const TO_NOWHERE = />>?[ \t]*(?:&\d+|&-|\/dev\/null|\$null|nul)(?=[\s;|&)`]|$)/iy
const BLOCK_COMMENT = /<#[\s\S]*?#>/y
const HERE_STRING = /@(["'])[ \t]*\r?\n/y
const NEW_LINE = /\r?\n/y
/** `\c` takes a whole escape after it, but no quote that ends the text. */
const ANSI_ESCAPE = /\\(?:x([\da-fA-F]{1,2}|\{)|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|([0-7]{1,3})|c(\\[\s\S]|[^'\\])|([\s\S]))/y
const ANSI_LETTERS: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', c: '\\c', e: '\x1b', E: '\x1b', f: '\f', v: '\v' }
/** Without a bracket in it, `$((…))` is always a sum and runs nothing. */
const SUM = /\$\(\([\w\s+\-*/%<>]*\)\)/y
/** In PowerShell, what makes the `(…)` after it an argument: a word and a space, unless that word is its own. */
const TAKES_ARGUMENT = /(?:^|[;|&(){}\n])[ \t]*(?!(?:if|elseif|while|until|for|foreach|switch|return|\$[\w:]+\s*\+?=)[ \t]*(?:[^;|&(){}\n]*=[ \t]*)?$)[^\s;|&(){}][^;|&(){}\n]*[ \t]$/i

/** What stands in a word where a command's output comes. */
export const SUBSTITUTED = '$()'

/** The word that follows a string given to a variable of PowerShell: `$m = 'ls'` runs nothing, `$m = ls` does. */
const IS_STRING = '\u0001'
const STARTS_ASSIGNMENT = /(^|[\s;|&({])\$[\w:]+\s*\+?=\s*$/

/** Text as one quoted piece that segments() gives back unchanged. */
const quote = (text: string) => `'${text.replace(/'/g, `'"'"'`)}'`

/** Reads a command by its shell's own rules, or gives null when a quote or a `$(` in it doesn't close. */
export function readCommand(source: string, shell: Shell): Script | null {
  const isSh = shell === 'sh'
  const escape = isSh ? '\\' : '`'
  let at = 0
  let isClosed = true

  const matchAt = (pattern: RegExp, from = at) => {
    pattern.lastIndex = from
    return pattern.exec(source)
  }

  /** The text up to `end`, which stands after `at`. */
  const literal = (end: string): string => {
    const close = source.indexOf(end, at)
    if (close === -1) isClosed = false
    const text = source.slice(at, close === -1 ? source.length : close)
    at += text.length + end.length

    return text
  }

  /** Takes what the shell replaces by a command's output, or by a sum: `$(…)` and backticks. Null when `at` is at none. */
  const substituted = (script: Script): string | null => {
    const sum = isSh ? matchAt(SUM) : null
    if (sum) {
      at += sum[0].length
      return '0'
    }
    const isBacktick = isSh && source[at] === '`'
    if (!isBacktick && !source.startsWith('$(', at)) return null
    at += isBacktick ? 1 : 2
    script.inner.push(read(isBacktick ? '`' : ')'))

    return SUBSTITUTED
  }

  /** Text in double quotes, up to `end`; the commands in it go to `script`. */
  const expanded = (script: Script, end: string): string => {
    let text = ''
    while (at < source.length) {
      const ch = source[at] ?? ''
      const next = source[at + 1] ?? ''
      if (source.startsWith(end, at)) {
        at += end.length
        return text.replace(/\$\{(\w+)\}/g, '$$$1')
      }
      if (ch === escape && (!isSh || '"\\$`\n'.includes(next))) {
        text += next === '\n' ? '' : next
        at += 2
      } else {
        const output = substituted(script)
        text += output ?? ch
        if (output === null) at++
      }
    }
    isClosed = false

    return text
  }

  /** `$'…'`, in which a backslash works, also `\x2d` and `\055` for a dash. */
  const ansi = (): string => {
    let text = ''
    for (at += 2; at < source.length; ) {
      if (source[at] === "'") {
        at++
        return text
      }
      const [all, x, u, U, octal, control, letter] = matchAt(ANSI_ESCAPE) ?? [source[at] ?? '']
      const hex = x ?? u ?? U
      const code = hex ? parseInt(hex, 16) : octal ? parseInt(octal, 8) & 255 : control ? control.charCodeAt(0) & 31 : null
      // Bash cuts the text at a NUL, and `\x{…}` is a spelling of its own: neither is read here.
      if (code === 0 || hex === '{') isClosed = false
      else if (code !== null) text += code > 0x10ffff ? '?' : String.fromCodePoint(code)
      else text += letter === undefined ? all : (ANSI_LETTERS[letter] ?? letter)
      if (control?.[0] === '\\' && control[1] !== '\\') text += control[1]
      at += all.length
    }
    isClosed = false

    return text
  }

  /** Takes the here-document that starts on the next line. One without its end word stays, to be read as commands. */
  const takeDocument = (script: Script, end: string, isLiteral: boolean) => {
    const start = at + 1
    for (let from = start; from <= source.length; ) {
      const lineEnd = source.indexOf('\n', from)
      const to = lineEnd === -1 ? source.length : lineEnd
      if (source.slice(from, to).trim() === end) {
        const body = source.slice(start, from)
        script.inputs.push(body)
        if (!isLiteral && /\$\(|`/.test(body)) {
          const inText = readCommand(`"${body.replace(/"/g, ' ')}\n"`, shell)
          if (inText === null) isClosed = false
          else script.inner.push(...inText.inner)
        }
        at = to
        return
      }
      if (lineEnd === -1) return
      from = lineEnd + 1
    }
  }

  /** The commands up to `end`: a closing bracket, a backtick, or '' for the end of the source. */
  const read = (end: string): Script => {
    const script: Script = { text: '', writesFile: false, inputs: [], inner: [] }
    const documents: { end: string; isLiteral: boolean }[] = []
    let brackets = 0
    let isAfterGroup = false
    const isWordStart = () => /^$|[\s;|&(]/.test(script.text.slice(-1)) || (isAfterGroup && script.text.endsWith(')'))
    const addString = (text: string) => {
      const isAssigned = !isSh && STARTS_ASSIGNMENT.test(script.text.slice(-200))
      script.text += quote(text) + (isAssigned ? ` ${IS_STRING}` : '')
    }
    while (at < source.length) {
      const ch = source[at] ?? ''
      const next = source[at + 1] ?? ''
      let match: RegExpExecArray | null = null
      let output: string | null = null
      if (ch === end && brackets === 0) {
        at++
        return script
      }
      if (ch === escape && next !== '') {
        match = matchAt(NEW_LINE, at + 1)
        if (match) {
          at += 1 + match[0].length
        } else if (isSh && /[\w.:/-]/.test(next)) {
          // A Windows path keeps it: C:\work\a.ts. In an option, such as `\-o`, it only hides the letter.
          const word = (/[^\s;|&()]*$/.exec(script.text.slice(-200))?.[0] ?? '').replace(/'/g, '')
          const isOption = word === '' ? next === '-' : word.startsWith('-')
          script.text += isOption ? next : ch
          at += isOption ? 2 : 1
        } else {
          script.text += next === '\\' ? next : quote(next)
          at += 2
        }
      } else if ((output = substituted(script)) !== null) {
        addString(output)
      } else if (!isSh && ch === '(' && TAKES_ARGUMENT.test(script.text.slice(-500))) {
        at++
        script.inner.push(read(')'))
        addString(SUBSTITUTED)
      } else if (ch === '#' && isWordStart()) {
        const lineEnd = source.indexOf('\n', at)
        at = lineEnd === -1 ? source.length : lineEnd
        if (lineEnd === -1 && end !== '') isClosed = false
      } else if (!isSh && (match = matchAt(BLOCK_COMMENT))) {
        script.text += ' '
        at += match[0].length
      } else if (!isSh && (match = matchAt(HERE_STRING))) {
        at += match[0].length
        addString(match[1] === "'" ? literal("\n'@") : expanded(script, '\n"@'))
      } else if (isSh && ch === '$' && next === "'") {
        script.text += quote(ansi())
      } else if (isSh && ch === '$' && next === '"') {
        at++
      } else if (ch === '"') {
        at++
        addString(expanded(script, '"'))
      } else if (ch === "'") {
        at++
        addString(literal("'"))
      } else if (source.startsWith('<<<', at)) {
        script.text += ' <<< '
        at += 3
      } else if (isSh && (match = matchAt(HERE_DOCUMENT))) {
        const word = match[1] ?? match[2]
        documents.push({ end: word ?? match[3] ?? '', isLiteral: word !== undefined || match[0].includes('\\') })
        script.text += ' '
        at += match[0].length
      } else if (ch === '\n') {
        for (const document of documents.splice(0)) takeDocument(script, document.end, document.isLiteral)
        script.text += '\n'
        at++
      } else if ((match = matchAt(VARIABLE))) {
        script.text += match[0]
        at += match[0].length
      } else if ((match = matchAt(BRACES)) && (!isWordStart() || /^\{\}$|,|\.\./.test(match[0]))) {
        script.text += quote(match[0])
        at += match[0].length
      } else if (ch === '>') {
        // The number or `&` before it belongs to it.
        const before = /(?:&|\*|(?<!\S)\d+)$/.exec(script.text.slice(-4))?.[0] ?? ''
        script.text = script.text.slice(0, script.text.length - before.length)
        match = matchAt(TO_NOWHERE)
        if (!match) script.writesFile = true
        script.text += match ? ' ' : '>'
        at += match ? match[0].length : 1
      } else {
        if (ch === '(') brackets++
        if (ch === ')') {
          brackets = Math.max(0, brackets - 1)
          isAfterGroup = true
        }
        script.text += ch
        at++
      }
    }
    if (end !== '') isClosed = false

    return script
  }

  const script = read('')

  return isClosed ? script : null
}

// ---------- the program a command runs ----------

/** Words before a command that belong to the shell. */
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '.'])
/** Programs that run the command after them, each with its flags that take the next word: `xargs -d '\n'`, `env -u NAME`. */
const RUNNERS = new Map<string, RegExp>([
  ['xargs', /^(-[adEILnPs]|--(arg-file|delimiter|max-args|max-procs|max-chars))$/],
  ['env', /^(-[uC]|--(unset|chdir))$/],
  ['timeout', /^(-[ks]|--(kill-after|signal))$/],
  ['sudo', /^(-[ughpCDRTUrt]|--(user|group|host|prompt|chdir|chroot|other-user|role|type))$/],
  ['doas', /^-[uC]$/],
  ['nice', /^(-n|--adjustment)$/],
  ['stdbuf', /^(-[ioe]|--(input|output|error))$/],
  ['time', /^(-[of]|--(output|format))$/],
  ['exec', /^-a$/],
  ['npx', /^(-p|--package)$/],
  ['uvx', /^(-p|--from|--with|--python)$/],
  ['pipx', /^--(spec|python)$/],
  ['wsl', /^(-[du]|--(distribution|user|cd|shell-type))$/],
  ['start', /^\/d$/i],
  ['start-process', /^-(argumentlist|args|windowstyle|workingdirectory|verb|redirect\w+)$/i],
  ['saps', /^-(argumentlist|args|windowstyle|workingdirectory|verb|redirect\w+)$/i],
  ...['command', 'builtin', 'nohup', 'setsid', 'bunx', 'winpty'].map((name): [string, RegExp] => [name, /^$/]),
])
const VC_TOOLS = new Set(['git', 'gh', 'glab'])
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/

/** The simple commands of a script; `$r=git log` is split like `$r = git log`. */
export function commandsOf(script: Script): string[][] {
  return segments(script.text).map(words => {
    const capture = /^(\$[\w:]+)=(.*)$/s.exec(words[0] ?? '')

    return capture ? [capture[1] ?? '', '=', ...(capture[2] ? [capture[2]] : []), ...words.slice(1)] : words
  })
}

/** Shells, and programs that hand their arguments to one. */
export const SHELLS = new Set([...WRAPPERS, 'watch', 'trap'])

/**
 * The program a simple command runs, and where its name stands. `tool` is ''
 * when nothing runs. With `isWary`, git counts too where an unknown flag of a
 * program that runs another may have taken the word before it as its value.
 */
export function programOf(words: string[], vars: Map<string, string>, isWary: boolean): { tool: string; at: number } {
  // Text such as "a; git=b" gives git no other name; `$git` may be one.
  const toolAt = (at: number) => (VC_TOOLS.has(words[at] ?? '') ? (words[at] ?? '') : toolOf(words.slice(at, at + 1), vars).tool)
  let runner = ''
  let at = 0
  while (at < words.length) {
    const word = words[at] ?? ''
    const name = (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '')
    const valueFlags = RUNNERS.get(name)
    if (word.startsWith('$') && words[at + 1] === '=') {
      at += words[at + 3] === IS_STRING ? 4 : 2
    } else if (ASSIGNMENT.test(word) || KEYWORDS.has(name)) {
      at++
    } else if (valueFlags !== undefined) {
      runner = name
      at++
      // `command -v git` only asks where git is.
      if (name === 'command' && /^-v$/i.test(words[at] ?? '')) return { tool: '', at: 0 }
      const isFlag = name === 'start' ? /^(-|\/[a-z]+$|$)/i : /^(-|$|[\d.]+[smhd]?$)/
      while (at < words.length && isFlag.test(words[at] ?? '')) at += valueFlags.test(words[at] ?? '') ? 2 : 1
      const isMaybeValue = /^--\w[\w-]*$/.test(words[at - 1] ?? '') && !SHELLS.has(toolAt(at)) && !VC_TOOLS.has(toolAt(at))
      if (isWary && isMaybeValue && /^(git|gh|glab|.*[\\/]git\.exe)$/i.test(words[at + 1] ?? '')) at++
    } else {
      return { tool: toolAt(at) || name, at }
    }
  }

  return { tool: runner, at: Math.min(at, words.length) }
}

// ---------- programs that only look ----------

/** As a refusal names them. */
export const LOOKERS =
  "echo, grep, rg, find, ls, cat, head, tail, wc, cut, sort, uniq, pwd, `sed -n '10,40p' <file>`, " +
  'xargs only with echo, grep, ls, cat, head, tail, wc or cut, and in PowerShell Get-Content, Get-ChildItem, Get-Location, ' +
  'Select-String, Select-Object, Sort-Object, Measure-Object, Out-String, Write-Output and Test-Path'

/** Arguments the shell fills in, such as `$x` and `{a,b}`: they can become an option, or several words. */
const isFilledIn = (arg: string) => /\$|\{.*(,|\.\.).*\}/s.test(arg)

const SORT_FLAGS =
  /^--(numeric-sort|reverse|unique|ignore-case|version-sort|human-numeric-sort|general-numeric-sort|month-sort|random-sort|dictionary-order|ignore-leading-blanks|ignore-nonprinting|check|merge|stable|zero-terminated|debug|(key|field-separator|sort|check|parallel|batch-size|buffer-size)=.*)$/
/** Sort-Object's. The sort of Linux and macOS would read others, such as `-Bottom`, as `-o`. */
const SORT_OBJECT_FLAGS = /^-(property|descending|unique|casesensitive|top|stable)$/i

/** No `-o`, in any spelling, also Windows' own `/O`, and no `--compress-program`: only what is known to be harmless. */
function isSortLooking(args: string[], shell: Shell): boolean {
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? ''
    if (isFilledIn(arg) || /^\/{1,2}o[a-z]*(:.*)?$/i.test(arg)) return false
    if (!/^-./.test(arg) || arg === '--' || SORT_FLAGS.test(arg)) continue
    if (shell === 'powershell' && SORT_OBJECT_FLAGS.test(arg)) continue
    const short = /^-[bdfgiMhnRrVcCmsuz]*([kSt](.*))?$/s.exec(arg)
    if (!short) return false
    if (short[1] !== undefined && short[2] === '' && isFilledIn(args[++at] ?? '')) return false
  }

  return true
}

/** The second file that uniq is given is the one it writes. */
function isUniqLooking(args: string[]): boolean {
  let files = 0
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? ''
    if (isFilledIn(arg) || /[*?[]/.test(arg)) return false
    if (arg === '<') at++
    else if (arg.startsWith('<') || arg === '--') continue
    else if (!/^-./.test(arg)) files++
    else if (/^-[cdDiuz]*[fsw]$/.test(arg)) {
      if (!/^\d+$/.test(args[++at] ?? '')) return false
    } else if (
      !/^-[cdDiuz]*([fsw]\d+)?$/.test(arg) &&
      !/^--(count|repeated|ignore-case|unique|zero-terminated|(all-repeated|group)(=\w+)?|(skip-fields|skip-chars|check-chars)=\d+)$/.test(arg)
    ) {
      return false
    }
  }

  return files <= 1
}

const LINES = String.raw`(\d+|\$)(,(\+?\d+|\$))? *p`
const PRINTS_LINES = new RegExp(`^ *${LINES}( *; *${LINES})* *;? *$`)

/** `-n` and lines to print, nothing else: sed's own commands can write files and run programs. */
function isSedLooking(args: string[]): boolean {
  if (!/^(-n|--quiet|--silent)$/.test(args[0] ?? '')) return false
  let at = 1
  if (args[at] === '-e') {
    for (; args[at] === '-e'; at += 2) if (!PRINTS_LINES.test(args[at + 1] ?? '')) return false
  } else if (!PRINTS_LINES.test(args[at++] ?? '')) {
    return false
  }

  // GNU sed takes options after the files too.
  return args.slice(at).every(arg => !/^-./.test(arg) && !isFilledIn(arg))
}

/** Programs that are given each argument by xargs: none has an option that writes or runs something. */
const FED = new Set(['echo', 'grep', 'egrep', 'fgrep', 'ls', 'cat', 'head', 'tail', 'wc', 'cut'])

export const isXargs = (word: string) => /(^|[\\/])xargs(\.exe)?$/i.test(word)

/** Only flags that every xargs reads the same way, so that the program is surely the one that is checked. */
function isXargsLooking(args: string[]): boolean {
  let at = 0
  let replaced: string | undefined
  for (; /^-/.test(args[at] ?? ''); at++) {
    const arg = args[at] ?? ''
    if (/^-[0rtx]*[nLPs]$/.test(arg)) {
      if (!/^\d+$/.test(args[++at] ?? '')) return false
    } else if (arg === '-d') {
      at++
    } else if (arg.startsWith('-I')) {
      replaced = arg.slice(2) || args[++at]
      if (!replaced) return false
    } else if (!/^(-[0rtx]+|-[0rtx]*[nLPs]\d+|-d.+|--(null|no-run-if-empty|verbose|exit|max-(args|procs|chars)=\d+|delimiter=.+))$/s.test(arg)) {
      return false
    }
  }
  if (args.slice(0, at).some(isFilledIn)) return false
  const program = args[at]
  if (program === undefined) return true
  // `-I grep` would put its input in the place of the program.
  if (replaced !== undefined && program.includes(replaced)) return false

  return FED.has((program.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, ''))
}

const ANY = () => true
/** `{-delete,-print}` is looked into too. */
const without = (refused: RegExp) => (args: string[]) =>
  !args.some(arg => [arg, ...arg.split(/[{},]/)].some(part => refused.test(part)))
/** Each program that only looks, and with which arguments it does. */
const LOOKING = new Map<string, (args: string[], shell: Shell) => boolean>([
  ['rg', without(/^--(pre|hostname-bin)(=|$)/)],
  ['find', without(/^-(exec|ok|delete|fprint|fls)/)],
  ['sort', isSortLooking],
  ['uniq', isUniqLooking],
  ['sed', isSedLooking],
  ...[
    'echo', 'grep', 'egrep', 'fgrep', 'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'cut', 'pwd',
    'get-content', 'get-childitem', 'get-location', 'select-string', 'select-object', 'sort-object',
    'measure-object', 'out-string', 'write-output', 'test-path',
  ].map((name): [string, () => boolean] => [name, ANY]),
])
/** PowerShell's short names. Elsewhere some of them are other programs. */
const ALIASES = new Map([
  ['gc', 'get-content'], ['gci', 'get-childitem'], ['gl', 'get-location'], ['sls', 'select-string'],
  ['select', 'select-object'], ['measure', 'measure-object'], ['write', 'write-output'],
])
const SAYS_TEXT = new Set(['echo', 'write-output'])

/**
 * Whether a program only looks at files or at what is piped to it. `words` is
 * its whole command, and its name stands at `at`. In a substitution text of the
 * command's own could become an option or a program, so nothing may print it there.
 */
export function isLooker(tool: string, words: string[], at: number, shell: Shell, isSubstituted: boolean): boolean {
  if (isXargs(words[0] ?? '')) return !isSubstituted && isXargsLooking(words.slice(1))
  if (words.slice(0, at).some(isXargs)) return false
  const name = (shell === 'powershell' && ALIASES.get(tool)) || tool

  return !(isSubstituted && SAYS_TEXT.has(name)) && (LOOKING.get(name)?.(words.slice(at + 1), shell) ?? false)
}

/** A piece of text as quote() gives it. */
const QUOTED = /'[^']*'(?:"'"'[^']*')*/g

/** Whether a PowerShell script calls a method, such as `$_.Delete()`: what one does can't be told. */
export const callsMethod = (script: Script) => /(\.|::)[^\s;|&(){}]*\(/.test(script.text.replace(QUOTED, '_'))

// ---------- shells in a command ----------

/** Which shell reads the command that a wrapper is given. */
export const shellOf = (wrapper: string): Shell =>
  ['pwsh', 'powershell', 'iex', 'invoke-expression'].includes(wrapper) ? 'powershell' : 'sh'

/** An encoded PowerShell command: `-e`, `-ec` and the prefixes of -EncodedCommand. */
export const isEncoded = (wrapper: string, args: string[]) =>
  ['pwsh', 'powershell'].includes(wrapper) && args.some(arg => /^-(ec?|en[a-z]*)$/i.test(arg))

/** PowerShell's flags that take the next word, and their short forms. */
const POWERSHELL_VALUE_FLAG = /^-(ep|ex\w*|w|wi\w*|wd|wo\w*|o\w*|if|inp\w*|v|ver\w*|config\w*|psc\w*|settings\w*|custom\w*)$/i

/** The command or script a wrapper is given, without the wrapper's own flags; '' when it reads its input. */
export function wrappedCommand(wrapper: string, args: string[]): string {
  let at = 0
  if (wrapper === 'cmd') {
    // `/c`, and `//c` as Git Bash needs it.
    for (; at < args.length; at++) {
      const flag = /^\/{1,2}([a-z])(.*)$/i.exec(args[at] ?? '')
      if (!flag) break
      if (/[ck]/i.test(flag[1] ?? '')) return [flag[2] ?? '', ...args.slice(at + 1)].join(' ').trim()
    }
  } else if (shellOf(wrapper) === 'powershell') {
    while (/^-/.test(args[at] ?? '')) at += POWERSHELL_VALUE_FLAG.test(args[at] ?? '') ? 2 : 1
  } else {
    // The first word that is no flag is the command after -c, or else a script. `-euo pipefail`: -o takes a value.
    for (; /^[-+]/.test(args[at] ?? ''); at++) {
      const flag = args[at] ?? ''
      if (wrapper !== 'trap' && /^-[a-z]*s[a-z]*$/.test(flag) && !flag.includes('c')) return ''
      if (wrapper === 'watch' ? /^(-n|--interval)$/.test(flag) : /^([-+][a-z]*o|--rcfile|--init-file)$/i.test(flag)) at++
    }
    if (args[at] === '/dev/stdin') return ''
  }

  return args.slice(at).join(' ')
}
