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
  /** The commands in `$(…)` or backticks inside double quotes. */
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

/** What stands in a quoted word where a command's output comes. */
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
      } else if (ch === '$' && next === '(') {
        at += 2
        script.inner.push(read(')'))
        text += SUBSTITUTED
      } else if (isSh && ch === '`') {
        at++
        script.inner.push(read('`'))
        text += SUBSTITUTED
      } else {
        text += ch
        at++
      }
    }
    isClosed = false

    return text
  }

  /** `$'…'`, in which a backslash works. */
  const ansi = (): string => {
    let text = ''
    for (at += 2; at < source.length; at++) {
      const ch = source[at] ?? ''
      if (ch === "'") {
        at++
        return text
      }
      if (ch !== '\\') text += ch
      else if (source[++at] === 'n') text += '\n'
      else text += source[at] === 't' ? '\t' : (source[at] ?? '')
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
    /** The open brackets: true for `$(`, whose `)` is part of a word. */
    const brackets: boolean[] = []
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
      if (ch === end && brackets.length === 0) {
        at++
        return script
      }
      if (ch === escape && next !== '') {
        match = matchAt(NEW_LINE, at + 1)
        if (match) {
          at += 1 + match[0].length
        } else if (isSh && /[\w.:/-]/.test(next)) {
          // A Windows path: C:\work\a.ts.
          script.text += ch
          at++
        } else {
          script.text += next === '\\' ? next : quote(next)
          at += 2
        }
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
        if (ch === '(') brackets.push(script.text.endsWith('$'))
        if (ch === ')') isAfterGroup = !brackets.pop()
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
  ['xargs', /^(-[adEILnPs]|--(arg-file|delimiter|max-lines|max-args|max-procs|max-chars))$/],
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
export const LOOKERS = 'grep, rg, ls, cat, head, tail, wc, pwd and find'
/** Each program that only looks, with the flags that make it run another, delete or write. */
const LOOKING = new Map<string, RegExp | null>([
  ['rg', /^--(pre|hostname-bin)(=|$)/],
  ['find', /^-(exec|ok|delete|fprint|fls)/],
  ...[
    'grep', 'egrep', 'fgrep', 'ls', 'cat', 'head', 'tail', 'wc', 'pwd',
    'get-content', 'get-childitem', 'select-string', 'get-location',
  ].map((name): [string, null] => [name, null]),
])

/** Whether a program with these arguments only looks at files or at what is piped to it. */
export function isLooker(tool: string, args: string[]): boolean {
  const refused = LOOKING.get(tool)

  return refused !== undefined && !args.some(arg => refused?.test(arg))
}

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
