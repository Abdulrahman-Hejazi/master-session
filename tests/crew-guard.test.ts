import { expect, test } from 'claude-code/testing'

import { MODE_REASON, TYPES, agentVerdict, isCodeHost, isTestFile, masterVerdict, typeOf, type AgentAt, type MasterAt } from '../hooks/crew-guard'
import type { AgentType } from '../types'

type Input = Record<string, unknown>
type Call = [tool: string, input: Input]

const SHOP = 'D:/work/shop'
const REQUEST = `${SHOP}/docs/master-agent/2026-12-29-a`
const UUID = 'mcp__0b7e3c52-3f0e-4d53-9d3a-0d6c2f1f7a11__'
const MASTER: MasterAt = { cwd: SHOP, home: 'C:/Users/me', ownMaster: 'local_owner', agents: ['a1b2c3', 'refunds'] }
const AGENT: AgentAt = { cwd: SHOP, home: 'C:/Users/me', folder: SHOP, report: `${REQUEST}/01-explorer.md` }

const bash = (command: string): Call => ['Bash', { command }]
const write = (file_path: string): Call => ['Write', { file_path, content: '' }]
const powershell = (command: string): Call => ['PowerShell', { command }]
const edit = (file_path: string): Call => ['Edit', { file_path, old_string: 'a', new_string: 'b' }]
/** Tools that make another session run. */
const SESSION_TOOLS: Call[] = [
  ['mcp__ccd_session__start_session', { title: 'x' }],
  ['mcp__ccd_session__hand_off_to_session', { title: 'x' }],
  ['RemoteTrigger', { action: 'run' }],
  ['mcp__scheduled-tasks__create_scheduled_task', {}],
  ['mcp__scheduled-tasks__update_scheduled_task', {}],
  ['mcp__scheduled-tasks__run_scheduled_task', {}],
]
const WORKTREE_TOOLS: Call[] = [['EnterWorktree', {}], ['ExitWorktree', { action: 'keep' }], ['mcp__ccd_host__clean_up_worktrees', {}]]
const show = ([tool, input]: Call) => `${tool} ${JSON.stringify(input)}`

// ---------- the master ----------

/** The calls whose answer isn't the expected one, so that a failure names them. */
function wrongForMaster(expected: 'allowed' | 'refused', calls: Call[]): string[] {
  return calls
    .filter(([tool, input]) => {
      const verdict = masterVerdict(tool, input, MASTER)
      return expected === 'allowed' ? verdict !== null : !verdict?.startsWith('Master agent: ')
    })
    .map(show)
}

const MASTER_ROWS: { name: string; allowed?: Call[]; refused?: Call[] }[] = [
  {
    name: 'reads, writes and edits Markdown anywhere, its plan included',
    allowed: ['README.md', 'docs/x/00-plan.md', `${REQUEST}/00-plan.md`, '~/.claude/projects/p/memory/x.md', 'D:\\other\\A.MD'].flatMap(
      path => [['Read', { file_path: path }] as Call, write(path), edit(path)],
    ),
  },
  {
    name: "reads an agent's handover file but doesn't change it",
    allowed: [['Read', { file_path: `${REQUEST}/01-explorer.md` }]],
    refused: [
      write('docs/master-agent/2026-12-29-a/01-explorer.md'),
      edit(`${REQUEST}/01-explorer.md`),
      edit('docs\\master-agent\\2026-12-29-a\\01-explorer.md'),
      edit('/d/WORK/shop/docs/master-agent/2026-12-29-a/00-plan.md/../01-explorer.md'),
      edit('docs/master-agent./2026-12-29-a/01-explorer.md'),
    ],
  },
  {
    name: 'opens and changes no other file',
    refused: [
      ...['notes.txt', 'a.pdf', 'a.png', 'src/a.ts', 'Dockerfile', 'docs', 'docs/a.md/../../src/a.ts'].map(
        (file_path): Call => ['Read', { file_path }],
      ),
      ['Read', {}],
      edit('src/a.ts'),
      edit('notes.txt'),
      write('src/a.ts'),
      write('docs/a.md/../a.ts'),
      ['MultiEdit', { file_path: 'a.md', edits: [{ file_path: 'src/a.ts' }] }],
      ['NotebookEdit', { notebook_path: 'a.ipynb', new_source: '' }],
    ],
  },
  {
    name: 'searches Markdown only',
    allowed: [
      ['Grep', { pattern: 'x', glob: '*.md' }],
      ['Grep', { pattern: 'x', glob: '**/*.md' }],
      ['Grep', { pattern: 'x', glob: '**/{README,GUIDE}.md' }],
      ['Grep', { pattern: 'x', type: 'md' }],
      ['Grep', { pattern: 'x', path: 'docs/a.md' }],
      ['Grep', { pattern: 'x', path: 'docs', glob: '*.md' }],
      ['Glob', { pattern: '**/*.md' }],
      ['Glob', { pattern: 'docs/master-agent/**/*.md' }],
      ['Grep', { pattern: 'x', path: 'docs/v1.2', glob: '*.md' }],
    ],
    refused: [
      ['Grep', { pattern: 'x' }],
      ['Grep', { pattern: 'x', path: 'docs' }],
      ['Grep', { pattern: 'x', glob: '*.ts' }],
      ['Grep', { pattern: 'x', glob: '{*.ts,*.md}' }],
      ['Grep', { pattern: 'x', glob: '*.ts *.md' }],
      ['Grep', { pattern: 'x', glob: '*.ts,*.md' }],
      ['Grep', { pattern: 'x', glob: '!*.md' }],
      ['Grep', { pattern: 'x', glob: '*.ts', type: 'md' }],
      ['Grep', { pattern: 'x', path: 'src/a.ts', glob: '*.md' }],
      ['Grep', { pattern: 'x', path: 'src/a.ts', type: 'md' }],
      ['Grep', { pattern: 'x', path: 'src/Makefile', type: 'md' }],
      ['Grep', { pattern: 'x', path: 'Dockerfile', glob: '*.md' }],
      ['Grep', { pattern: 'x', path: '.env', glob: '*.md' }],
      ['Glob', { pattern: '**/*' }],
      ['Glob', { pattern: 'src/**' }],
      ['Glob', { pattern: '*.{md,ts}' }],
      ['Glob', {}],
      ['LSP', { operation: 'hover' }],
      ['mcp__ide__getDiagnostics', {}],
    ],
  },
  {
    name: 'runs nothing',
    allowed: [
      ['mcp__terminal__read_terminal', {}],
      ['mcp__Claude_Browser__preview_start', { url: 'https://example.com' }],
    ],
    refused: [
      bash('ls'),
      bash('echo hi'),
      bash('git status'),
      ['PowerShell', { command: 'ls' }],
      ['Monitor', { command: 'tail -f a.log' }],
      ['mcp__terminal__run_in_terminal', { command: 'ls' }],
      bash('git log | head -5'),
      bash('grep x README.md'),
      ['mcp__terminal__open_terminal_tab', {}],
      ['mcp__Claude_Browser__preview_start', { name: 'web' }],
      ['mcp__ide__executeCode', { code: 'x' }],
    ],
  },
  {
    name: 'starts its own eight types and nothing else',
    allowed: TYPES.map((type): Call => ['Agent', { subagent_type: `master-session:${type}`, prompt: 'x' }]),
    refused: [
      ['Agent', { subagent_type: 'Explore', prompt: 'x' }],
      ['Agent', { subagent_type: 'tester', prompt: 'x' }],
      ['Agent', { prompt: 'x' }],
      ['Agent', { subagent_type: 'master-session:tester', isolation: 'remote', prompt: 'x' }],
      ['Agent', { subagent_type: 'master-session:tester', isolation: 'worktree', prompt: 'x' }],
      ['Workflow', { script: 'x' }],
    ],
  },
  {
    name: 'writes to its agents and its own master only',
    allowed: [
      ['SendMessage', { to: 'a1b2c3', message: 'x' }],
      ['SendMessage', { to: 'refunds', message: 'x' }],
      ['SendMessage', { to: 'local_owner', message: 'x' }],
      ['mcp__ccd_session_mgmt__send_message', { session_id: 'local_owner', message: 'x' }],
    ],
    refused: [
      ['SendMessage', { to: 'local_other', message: 'x' }],
      ['SendMessage', { message: 'x' }],
      ['mcp__ccd_session_mgmt__send_message', { session_id: 'local_other', message: 'x' }],
      ...SESSION_TOOLS,
      ...WORKTREE_TOOLS,
    ],
  },
  {
    name: 'loads its own skill but turns no mode on or off',
    allowed: [
      ['Skill', { skill: 'master-session:master-agent' }],
      ['Skill', { skill: 'master-session:master-agent', args: ' ' }],
      ['Skill', { skill: 'pdf', args: 'a.pdf' }],
    ],
    refused: [
      ['Skill', { skill: 'master-session:master-agent', args: 'off' }],
      ['Skill', { skill: 'master-session:master-session', args: 'off' }],
      ['Skill', { skill: 'master-session:master-session', args: 'on' }],
      ['Skill', { skill: 'master-session:master-session' }],
    ],
  },
  {
    name: 'uses tools that touch no code, and no code host',
    allowed: [
      ['AskUserQuestion', { questions: [] }],
      ['TaskStop', { task_id: 'a1b2c3' }],
      ['TaskCreate', { subject: 'x' }],
      ['CronCreate', { cron: '0 9 * * *' }],
      ['ToolSearch', { query: 'x' }],
      [`${UUID}getJiraIssue`, {}],
      [`${UUID}slack_send_message`, {}],
    ],
    refused: [
      ['mcp__github__get_commit', {}],
      [`${UUID}get_file_contents`, {}],
      ['mcp__gitlab__list_merge_requests', {}],
      ['mcp__ccd_pr__set_auto_merge', {}],
      ['mcp__ccd_pr__get_status', {}],
    ],
  },
]

for (const { name, allowed = [], refused = [] } of MASTER_ROWS) {
  test(`the master ${name}`, () => {
    expect(wrongForMaster('allowed', allowed)).toEqual([])
    expect(wrongForMaster('refused', refused)).toEqual([])
  })
}

test('a master without a master of its own writes to its agents only', () => {
  const at = { ...MASTER, ownMaster: null }
  expect(masterVerdict('SendMessage', { to: 'refunds' }, at)).toBe(null)
  expect(masterVerdict('SendMessage', { to: 'local_owner' }, at)?.startsWith('Master agent: ')).toBe(true)
  expect(masterVerdict('mcp__ccd_session_mgmt__send_message', {}, at)?.startsWith('Master agent: ')).toBe(true)
})

test('the master may search a folder of its own whose name has a dot', () => {
  const at = { ...MASTER, cwd: 'D:/work/shop.web' }
  expect(masterVerdict('Grep', { pattern: 'x', path: 'D:/work/shop.web', glob: '*.md' }, at)).toBe(null)
})

test("the master's refusals say which agent does it instead", () => {
  const reason = ([tool, input]: Call) => masterVerdict(tool, input, MASTER) ?? ''
  expect(reason(['Read', { file_path: 'src/a.ts' }])).toMatch(/explorer.*analyst/)
  expect(reason(['Grep', { pattern: 'x' }])).toMatch(/`docs\/\*\*\/\*\.md`/)
  expect(reason(edit('src/a.ts'))).toMatch(/implementer.*tester.*docs writer/)
  expect(reason(bash('npm test'))).toMatch(/implementer.*tester.*git agent/)
  expect(reason(['mcp__github__get_commit', {}])).toMatch(/git agent/)
  expect(reason(['mcp__ide__executeCode', {}])).toBe(reason(bash('npm test')))
  expect(reason(['mcp__ide__getDiagnostics', {}])).toBe(reason(['LSP', {}]))
  // After a restart its agents of before are unknown.
  const gone = /writes only to its agents.*restart or a \/clear is gone: start a new one and name the files/
  expect(reason(['SendMessage', { to: 'a9f8e7', message: 'x' }])).toMatch(gone)
  expect(reason(['mcp__ccd_session__start_session', {}])).toMatch(/starts no sessions/)
  expect(reason(['mcp__ccd_session_mgmt__send_message', { session_id: 'local_other' }])).toMatch(/starts no sessions/)
})

// ---------- the agents ----------

/** The types for which the call isn't answered as expected. */
function wrongTypes([tool, input]: Call, allowedFor: readonly AgentType[], at: AgentAt = AGENT): string[] {
  return TYPES.filter(type => {
    const verdict = agentVerdict(type, tool, input, at)
    return allowedFor.includes(type) ? verdict !== null : !verdict?.startsWith('Master agent: ')
  }).map(type => `${type}: ${show([tool, input])}`)
}

const ALL = TYPES
const NONE: AgentType[] = []
const CODERS: AgentType[] = ['implementer', 'tester']
const OTHER = 'D:/work/other'

const AGENT_ROWS: { name: string; calls: Call[]; allowedFor: readonly AgentType[] }[] = [
  { name: 'write their own handover file', calls: [write(AGENT.report), edit(AGENT.report)], allowedFor: ALL },
  {
    name: 'write no other handover file and not the plan',
    calls: [
      write(`${REQUEST}/02-analyst.md`),
      edit(`${REQUEST}/00-plan.md`),
      write('docs/master-agent./2026-12-29-a/02-analyst.md'),
      write('docs/master-agent /2026-12-29-a/02-analyst.md'),
      write(`${OTHER}/docs/master-agent/2026-12-29-b/01-tester.md`),
    ],
    allowedFor: NONE,
  },
  { name: 'change code only as implementer', calls: [edit('src/a.ts'), edit(`${OTHER}/src/a.ts`)], allowedFor: ['implementer'] },
  { name: 'change tests as implementer or tester', calls: [edit('tests/a.test.ts'), write('src/ShopTest.java')], allowedFor: CODERS },
  { name: 'change tests in another folder only as implementer', calls: [edit(`${OTHER}/tests/a.test.ts`)], allowedFor: ['implementer'] },
  {
    name: 'change docs as implementer or docs writer, in any folder',
    calls: ['README.md', 'notes.txt', `${OTHER}/README.md`, `${OTHER}/notes.txt`].map(edit),
    allowedFor: ['implementer', 'docs-writer'],
  },
  {
    name: 'edit nothing when one of the files is not theirs',
    calls: [['MultiEdit', { file_path: AGENT.report, edits: [{ file_path: `${REQUEST}/02-analyst.md` }] }]],
    allowedFor: NONE,
  },
  {
    name: 'look with git',
    calls: [
      'git log -3',
      'git -C ../x diff',
      'cd x && git status',
      'git --no-pager show HEAD~2:src/a.ts',
      'git --git-dir=../x/.git blame a.ts',
      'git ls-files; git log @{u}..HEAD',
      'git log --author="a <a@b.c>" --format="%h > %s"',
      'bash -c "git log"',
      'GIT_PAGER=cat git diff',
      'git log 2>&1',
      'git log 2>/dev/null',
      'git log 2>$null',
      "# Look, don't touch\ngit status",
      "git status # what's new",
      'git log --grep=it\\\'s',
      'git log --author="the \\"b\\" team; or | so"',
      "git log --grep='it'\\''s; so'",
      'git log -- src/{a,b}.ts',
      'Set-Location D:/x; git status',
      'command -v git',
    ].map(bash),
    allowedFor: ALL,
  },
  {
    name: 'look at files in the shell, and pass the output on to a program that looks',
    calls: [
      ...[
        'cat a.ts',
        'git log | head -5',
        'grep -rn "it\'s | x" src',
        'egrep x a.ts; fgrep x a.ts; /usr/bin/grep x a.ts',
        'rg --files -g "*.ts" | wc -l',
        'ls -la src && pwd',
        'tail -n 20 a.log 2>&1',
        'find src -name "*.ts" -not -path "*/x/*" | head',
        'find . -type f \\( -name "*.ts" -o -name "*.md" \\) 2>/dev/null | grep -v x | wc -l',
        'cat a.ts > /dev/null',
        'bash -c "ls | head"',
        'cd src && ls',
        'grep -c x "$(git ls-files a.ts)"',
      ].map(bash),
      ['PowerShell', { command: 'Get-ChildItem -Recurse src | Select-String x' }],
      ['PowerShell', { command: 'Get-Content a.ts 2>$null; Get-Location' }],
      ['Monitor', { command: 'tail -f a.log | grep x' }],
    ],
    allowedFor: ALL,
  },
  {
    name: 'look with the everyday commands of a shell',
    calls: [
      'git status && echo "---" && git diff --stat',
      'git log --format=%an | sort | uniq -c | sort -rn',
      "sed -n '10,40p' a.ts",
      "git show HEAD:a.ts | sed -n '10,$p'",
      "sed -n -e 5p -e '8,+3p' a.ts b.ts",
      'sed --quiet "1,5p;9p" a.ts',
      'find . -name "*.ts" | xargs grep -l x',
      'find . -print0 | xargs -0 -n 1 grep -c x',
      'git ls-files | xargs -d "\\n" -r wc -l',
      'git ls-files | xargs -I{} head -3 {}',
      'ls | xargs cat',
      'echo $(git rev-parse HEAD)',
      'echo "on $(git branch --show-current)"',
      'echo -n a; echo; echo "a > b"',
      'cut -d, -f1 a.csv | sort -t, -k2,2n -u',
      'sort -k 2 --reverse --key=1 a.txt | uniq -f 1 -d',
      'sort --field-separator=o a.txt; sort -to a.txt',
      'uniq a.txt; uniq < a.txt; uniq -c -',
      'uniq --count --skip-fields=2 a.txt',
      'dir src',
    ].map(bash),
    allowedFor: ALL,
  },
  {
    name: 'ask git what it knows',
    calls: [
      'git rev-parse HEAD',
      'git grep -n x -- src',
      'git grep -e Only -A3 --or -e x',
      'git describe --tags',
      'git merge-base main HEAD',
      'git ls-tree HEAD',
      'git cat-file -p HEAD',
      'git branch --show-current',
      'git -C ../x branch --show-current',
      'git --version',
      'git check-ignore docs',
      "echo $'Done\\c' && git status",
      "echo $'a\\c\\'; git push # '",
      'git check-ignore -v docs/master-agent/x.md && echo ignored',
      "git grep -e '-O2'",
      "git grep -ne '-O2' -- src",
      "git grep -- '-O2' Makefile",
      "git grep -e '--output'",
      'git diff $(git merge-base main HEAD)',
      'git diff $(git merge-base main HEAD)..HEAD -- src',
    ].map(bash),
    allowedFor: ALL,
  },
  {
    name: 'look with the everyday commands of PowerShell',
    calls: [
      'git log | Select-Object -First 5',
      'git diff --stat | Out-String',
      'Write-Output "---"; git status',
      'Test-Path src/a.ts',
      'Get-ChildItem src | Measure-Object',
      'gc a.ts | select -Skip 10 -First 5',
      'gci -Recurse src -Filter *.ts | measure',
      'dir src | Sort-Object Length -Descending | Select-Object Name, Length',
      'gci src | sort LastWriteTime -Descending | select -First 3',
      'echo "a.b(c)"; pwd',
      'git log --grep "it\'s a.b(c)"',
      "git log --grep 'it''s a.b(c)'",
      'Get-Content (git ls-files a.ts)',
    ].map(powershell),
    allowedFor: ALL,
  },
  {
    name: 'let none of the everyday commands write, run another or change a file',
    calls: [
      'sort -o b.ts a.ts',
      'cat a.ts | sort -o b.ts',
      'sort -ob.ts a.ts',
      'sort -ro b.ts a.ts',
      'sort -bottom a.ts',
      'sort a.ts -uob.ts',
      'sort --output=b.ts a.ts',
      'sort --output b.ts a.ts',
      'sort --outp=b.ts a.ts',
      'sort --o b.ts a.ts',
      'sort --compress-program=./x a.ts',
      'sort --compress-program ./x a.ts',
      'sort --comp=./x a.ts',
      'sort.exe a.ts /O b.ts',
      'sort.exe a.ts //output b.ts',
      '"C:/Windows/System32/sort.exe" a.ts /OUT b.ts',
      'sort $(echo -ob.ts) a.ts',
      'sort "$(echo -ob.ts)" a.ts',
      'git log `echo --output=b.ts`',
      'uniq a.ts b.ts',
      'uniq -c a.ts b.ts',
      'uniq a.ts -c b.ts',
      'uniq -f 1 a.ts b.ts',
      'uniq -- a.ts b.ts',
      'uniq - b.ts',
      'sort {-ob.ts,a.ts}',
      'sort \\-o b.ts a.ts',
      'sort \\-\\o b.ts a.ts',
      'sort {\\-ob.ts,a.ts}',
      "sort ''\\-o b.ts a.ts",
      "sort $'-'\\o b.ts a.ts",
      'sort -\\o b.ts a.ts',
      'sort \\--out\\put=b.ts a.ts',
      "sort $'\\x2dob.ts' a.ts",
      "sort $'\\055ob.ts' a.ts",
      "sort $'\\u002dob.ts' a.ts",
      "sort $'\\455ob.ts' a.ts",
      'sed -n 1p \\-i a.ts',
      "sed -n 1p $'\\x2di' a.ts",
      'find . \\-delete',
      'rg \\--pre=./x y',
      'uniq {a,b}.ts',
      'sed -n 1p {-i,a.ts}',
      'ls | xargs -I {x,rm} grep a.ts',
      'ls | xargs -d {x,rm} grep a.ts',
      'find . {-delete,-print}',
      'uniq a.ts $(git ls-files b.ts)',
      'uniq $(git ls-files)',
      'sort $(git log -1 --format=-ob.ts) a.ts',
      'uniq *.ts',
      "sed -i 's/a/b/' a.ts",
      "sed -n -i 1,5p a.ts",
      'sed -n 1,5p a.ts -i',
      'sed -n 1,5p a.ts --in-place=.bak',
      'sed -n 1,5p a.ts -I .bak',
      "sed -n 'w b.ts' a.ts",
      "sed -n '1,5w b.ts' a.ts",
      "sed -n '1,5p;w b.ts' a.ts",
      "sed -n -e 1p -e 'w b.ts' a.ts",
      "sed -n '1e rm a.ts' a.ts",
      "sed -n '1,5p\nw b.ts' a.ts",
      'sed -n 1p -f x.sed a.ts',
      'sed 1,5p a.ts',
      'sed s/a/b/ a.ts',
      'ls | xargs rm',
      'ls | xargs find',
      'ls | xargs find . -name',
      'ls | xargs rg x',
      'ls | xargs sort',
      'ls | xargs uniq',
      'ls | xargs sed -n 1p',
      "ls | xargs sh -c 'rm a.ts'",
      'ls | xargs env rm',
      'ls | xargs xargs rm',
      'ls | /usr/bin/xargs find .',
      'ls | xargs -J grep grep rm grep',
      'ls | xargs -J grep rm grep',
      'ls | xargs -R grep rm x',
      'echo rm | xargs -I grep grep a.ts',
      'echo rm | xargs -Igrep grep a.ts',
      'echo rm | xargs -I e grep a.ts',
      'echo rm | xargs -igrep grep a.ts',
      'echo rm | xargs --replace=grep grep a.ts',
      'echo a.ts | xargs --max-lines rm grep',
      'echo rm a.ts | sh',
      '$(echo rm a.ts)',
      '`echo rm a.ts`',
      'ls; `echo rm a.ts`',
      'if $(echo rm a.ts); then ls; fi',
      'echo a > b.ts',
      'echo a >> b.ts',
      'echo a | tee b.ts',
      'echo $(npm test)',
      'echo a & npm test',
      'gci write a.go',
      'select a',
    ].map(bash),
    allowedFor: CODERS,
  },
  {
    name: 'let none of the everyday commands of PowerShell change a file or run another',
    calls: [
      'gci src | select { Remove-Item a.ts }',
      "gci src | select @{ n = 'x'; e = { Remove-Item a.ts } }",
      'gci a.ts | select { $_.Delete() }',
      'echo "it\'s" (gci a.ts).Delete()',
      'echo "it\'s" $x.Delete("it\'s")',
      'gci a.ts | select { echo $_.Delete() }',
      'gci a.ts | sort { echo $_."Delete"() }',
      'echo (gci a.ts).Delete()',
      'Write-Output ([IO.File]::Delete("a.ts"))',
      'echo "$((gci a.ts).Delete())"',
      'Write-Output (Remove-Item a.ts)',
      'Write-Output $(npm test)',
      'Test-Path (npm test)',
      '& (echo npm) test',
      'git log (echo --output=b.ts)',
      'gc a.ts | Out-File b.ts',
      'Write-Output a > b.ts',
      'sort.exe a.ts /O b.ts',
      '"npm test" | iex',
      'iex (echo "npm test")',
    ].map(powershell),
    allowedFor: CODERS,
  },
  { name: 'take no subcommand of git from input', calls: [bash('echo push | xargs git'), bash('echo push | xargs -n1 git')], allowedFor: NONE },
  {
    name: 'let git grep and cat-file run no program',
    calls: [
      'git grep -O x',
      'git grep \\-O./x x',
      "git grep $'\\x2dO./x' x",
      'git grep -e x -O',
      'git grep -A 3 -O x',
      'git log \\--output=b.ts',
      "git log $'\\x2d-output=b.ts'",
      'git grep -Ovim x',
      'git grep -lO x',
      'git grep -nO./x x',
      'git grep --open-files-in-pager x',
      'git grep --open-files-in-pager=./x x',
      'git grep --op=./x x',
      'git grep x a.ts --open=./x',
      'git -C ../x grep -iO./x x',
      'git grep --textconv x',
      'git cat-file --textconv HEAD:a.ts',
      'git cat-file --filters HEAD:a.ts',
    ].map(bash),
    allowedFor: NONE,
  },
  {
    name: 'let no program that looks run another, delete or write',
    calls: [
      ...[
        'find . -name x -exec rm {} \\;',
        'find . -execdir ./x +',
        'find . -ok rm {} \\;',
        'find . -okdir rm {} \\;',
        'find . -name x -delete',
        'find . -fprint a.txt',
        'find . -fprintf a.txt %p',
        'find . -fls a.txt',
        'rg --pre ./x y',
        'rg --pre=./x y',
        'rg --hostname-bin ./x y',
        'cat a.ts > b.ts',
        "cat > b.ts <<'EOF'\nx\nEOF",
        'ls >> a.txt',
        'grep x a.ts | tee b.ts',
        'ls | xargs rm',
        'cat a.ts | sed s/a/b/',
        'cat a.ts | awk 1',
        'ls | npm test',
        'cat build.sh | bash',
        'ls $(npm test)',
        'cat "$(npm test)"',
      ].map(bash),
      ['PowerShell', { command: 'Get-ChildItem | Remove-Item' }],
      ['PowerShell', { command: 'Get-Content a.ts | Set-Content b.ts' }],
      ['PowerShell', { command: 'Get-ChildItem | ForEach-Object { npm test }' }],
    ],
    allowedFor: CODERS,
  },
  {
    name: 'change something in git only as git agent',
    calls: [
      "echo $'\\c'; git push # '",
      "echo $'\\c\\' '; git push #'",
      "$'\\547it' push",
      'git commit -m x',
      'git push',
      'git -C ../x push',
      'git --no-pager -c user.name=log commit -m x',
      'cd x && git push',
      'bash -c "git push"',
      'bash -lc "cd x && git push"',
      'powershell -ExecutionPolicy Bypass -Command "git push"',
      'eval "git push"',
      'timeout 60 git push',
      'git \\\n  push',
      '"C:/Program Files/Git/bin/git.exe" push',
      'git log "$(git push)"',
      'git branch -D x',
      'git branch --show-current x',
      "# plain comment\ngit push",
      "git status # what's new\ngit push",
      "git log --grep=it\\'s; git push",
      'git commit -m "5\\" disk" && git push',
      "git commit -m 'Don'\\''t round' && git push",
      'bash -euo pipefail -c "git push"',
      "bash -c $'git push'",
      'cmd //c "git push"',
      'cmd //c git push',
      '# Don\'t include the build output\ngit add src && git commit -m "x"',
      "git ls-files -m | xargs -d '\\n' git add",
      'git ls-files | xargs -I % git add %',
      'env -u GIT_DIR git push',
      '/usr/bin/env git push',
      'winpty git push',
      'Start-Process git -ArgumentList push',
      'git log "`git push`"',
      "bash -c \"$(cat <<'EOF'\ngit push\nEOF\n)\"",
      'git push 2>&1 | tail',
      'git push 2>&1 | tail -5 | grep x',
      'env --unset GIT_DIR git push',
      'sudo --user me git push',
      'timeout -k 5 60 "C:/Program Files/Git/bin/git.exe" push',
      'sudo -n git push',
      'powershell -Version 5.1 -Command "git push"',
      'powershell -InputFormat None -Command "git push"',
      'powershell -InputFormat None -NoLogo git push',
      'wsl git push',
      'wsl -d Ubuntu -- git push',
      'watch git push',
      'watch -n 5 "git push"',
      'trap "git push" EXIT',
      'start /b git push',
      '(git status)# it\'s\ngit push # it\'s',
      'echo "5\\" disk" && git push',
      'echo $((1<<2))\ngit push',
      'g=git; x=$($g push)',
      'echo "$(g=git; $g push)"',
      'ls | xargs --max-lines git push',
    ].map(bash),
    allowedFor: ['git-agent'],
  },
  {
    name: 'hide no change in git behind quotes, comments, pipes and other programs',
    calls: [
      "npm test # doesn't need a server\ngit push",
      "sed -i 's/it'\\''s/its/' a.ts && git add a.ts && git commit -m x",
      'npm test && $r=git push',
      'bash <<< "git push"',
      "echo 'git push' | bash",
      'if true; then x; elif git push; then y; fi',
      'eval "$(echo git push)"',
      "bash <<'END-X'\ngit push\nEND-X",
      'bash <<\\EOF\ngit push\nEOF',
      'echo "it is; git push',
      'git log --author="a',
      "echo it's; git push",
      // What bash makes of the codes in `$'…'`.
      "$'gi\\x74\\0' push",
      "$'\\x{67}it' push",
      "git log $'--output\\0x' b.ts",
      "git log $'--output\\x00x' b.ts",
      "git log $'--output\\u0000x' b.ts",
      "git log $'--output\\U00000000x' b.ts",
      "git log $'--output\\400x' b.ts",
      "git log $'--output\\c@x' b.ts",
      "git log $'--output\\x{0}x' b.ts",
      "git log $'\\455-output=b.ts'",
      'npm test; xargs --unheard-of x git push',
      'bash -s -- a <<EOF\ngit push\nEOF',
      'bash /dev/stdin <<EOF\ngit push\nEOF',
      "(npm test)# it's\ngit push # it's",
      'echo $(date)#1; git push',
      'xargs -I{} sh -c "git add {}; npm test"',
    ].map(bash),
    allowedFor: NONE,
  },
  {
    name: 'run nothing else behind quotes and comments',
    calls: [
      "git log -3 # don't page\nnpm test",
      "git log --grep=it\\'s; npm test",
      "git log --author='Don'\\''t' && npm test",
      'git log "`npm test`"',
      'env -i npm test git',
      'echo "it is',
      "echo $'\\c'; npm test # '",
      "echo $'\\c'; rm -rf src # '",
      "echo $'\\c\\' '; npm test #'",
    ].map(bash),
    allowedFor: CODERS,
  },
  {
    name: 'are read by the rules of PowerShell there',
    calls: [
      ['PowerShell', { command: 'cd "D:\\x\\"; npm test' }],
      ['PowerShell', { command: 'git log --author="a`"b"; npm test' }],
      ['PowerShell', { command: "git log <# don't #>; npm test # it's" }],
    ],
    allowedFor: CODERS,
  },
  {
    name: 'commit and open pull requests through PowerShell with any text, only as git agent',
    calls: [
      'git commit -m "Don\'t call api.refund() twice"',
      "git commit -m 'Don''t call api.refund() twice'",
      "git commit -m @'\nDon't call api.refund() twice\n'@",
      'gh pr create --title "Don\'t retry" --body "See api.refund()"',
      'glab mr create -d "it\'s app.use(cors())"',
    ].map(powershell),
    allowedFor: ['git-agent'],
  },
  { name: 'change nothing in git through PowerShell', calls: [powershell('echo "a `" b"; git push')], allowedFor: ['git-agent'] },
  { name: 'hide no change in git behind iex', calls: [powershell("'git push' | iex")], allowedFor: NONE },
  {
    name: 'keep what git says, and see the changes of a pull request, only when they do more than look',
    calls: [
      'B="$(git branch --show-current)"',
      'gh pr diff 1',
      'gh -R o/r pr diff 1',
      'glab mr diff 1',
      'glab -R o/r mr diff 1',
    ].map(bash),
    allowedFor: [...CODERS, 'git-agent'],
  },
  { name: 'send git output to a file only with a full shell', calls: [bash('git diff > a.txt'), bash('git log 2>&1 >> a.txt')], allowedFor: CODERS },
  {
    name: 'never let git write a file or run a program of its own',
    calls: [
      'git log --output=a',
      'git diff --output a',
      'git show --ext-diff',
      'git -c alias.x=!sh x',
      "git -c 'alias.x=!sh' x",
      'git --config-env=alias.x=CMD x',
    ].map(bash),
    allowedFor: NONE,
  },
  {
    name: 'run other commands only with a full shell',
    calls: [
      'npm test',
      './gradlew build',
      'git log | sh',
      'git log & npm test',
      'git log "$(npm test)"',
      'git log $(npm test)',
      'bash build.sh',
      'bash build.sh -c "git log"',
    ].map(bash),
    allowedFor: CODERS,
  },
  {
    name: 'put something before git only when they do more than look',
    calls: [bash('GIT_EXTERNAL_DIFF=./x git diff'), bash('git ls-files | xargs git log')],
    allowedFor: [...CODERS, 'git-agent'],
  },
  {
    name: 'are judged the same in every shell',
    calls: [
      ['PowerShell', { command: 'npm test' }],
      ['Monitor', { command: 'npm test' }],
      ['mcp__terminal__run_in_terminal', { command: 'npm test' }],
      ['mcp__ide__executeCode', { code: 'x' }],
      ['mcp__Claude_Browser__preview_start', { name: 'web' }],
    ],
    allowedFor: CODERS,
  },
  { name: 'look at a pull request', calls: [bash('gh pr view 1'), bash('glab mr list')], allowedFor: [...CODERS, 'git-agent'] },
  {
    name: 'act on a pull request only as git agent',
    calls: [
      bash('gh pr merge 1'),
      bash('glab mr approve 1'),
      ['PowerShell', { command: '$gh = "C:/Program Files/GitHub CLI/gh.exe"; & $gh pr merge 1' }],
    ],
    allowedFor: ['git-agent'],
  },
  {
    name: 'use a code host, or make and remove worktrees, only as git agent',
    calls: [
      ['mcp__github__get_commit', {}],
      [`${UUID}merge_pull_request`, {}],
      ['mcp__ccd_pr__set_auto_merge', {}],
      ...WORKTREE_TOOLS,
    ],
    allowedFor: ['git-agent'],
  },
  {
    name: 'read and search everything, plan their steps and hand in',
    calls: [
      ['Read', { file_path: 'src/a.ts' }],
      ['Grep', { pattern: 'x' }],
      ['Glob', { pattern: '**/*' }],
      ['ToolSearch', { query: 'x' }],
      ['TaskCreate', { subject: 'x' }],
      ['TodoWrite', { todos: [] }],
      ['SubagentHandback', { message: 'x' }],
      ['Skill', { skill: 'pdf' }],
      [`${UUID}getJiraIssue`, {}],
      ['CronCreate', { cron: '0 9 * * *' }],
      ['mcp__ccd_pr__get_status', {}],
      ['mcp__Claude_Browser__preview_start', { url: 'https://example.com' }],
    ],
    allowedFor: ALL,
  },
  {
    name: 'start nobody, ask nobody and write to nobody',
    calls: [
      ['Agent', { subagent_type: 'master-session:tester', prompt: 'x' }],
      ['Workflow', { script: 'x' }],
      ['AskUserQuestion', { questions: [] }],
      ['SendMessage', { to: 'main', message: 'x' }],
      ['mcp__ccd_session_mgmt__send_message', { session_id: 'local_owner', message: 'x' }],
      ...SESSION_TOOLS,
      ['Skill', { skill: 'master-session:master-agent' }],
      ['Skill', { skill: 'master-session:master-session', args: 'off' }],
      ['Skill', { skill: 'master-agent' }],
    ],
    allowedFor: NONE,
  },
  {
    name: "leave the modes' own lists alone",
    calls: [
      edit('~/.claude/master-agents.txt'),
      write('C:\\Users\\me\\.claude\\master-sessions.txt'),
      bash('echo > ~/.claude/master-agents.txt'),
      bash('git log -- ~/.claude/master-sessions.txt'),
    ],
    allowedFor: NONE,
  },
]

for (const { name, calls, allowedFor } of AGENT_ROWS) {
  test(`agents ${name}`, () => {
    expect(calls.flatMap(call => wrongTypes(call, allowedFor))).toEqual([])
  })
}

test('the git agent commits with a message of several lines', () => {
  const message = 'Don\'t round "twice"\n\ngit push > later; npm test'
  for (const command of [
    `git commit -m "$(cat <<'EOF'\n${message}\nEOF\n)"`,
    `git commit -F - <<'EOF'\n${message}\nEOF`,
    `git commit -m "$(cat <<'END-X'\n${message}\nEND-X\n)" # it's done`,
    "git commit -m 'Use `a` and $(b)'",
    'gh pr create \\\n  --title "Refunds" \\\n  --body "a > b"',
    'git -c core.pager=cat stash drop stash@{0}',
  ]) {
    expect(agentVerdict('git-agent', 'Bash', { command }, AGENT)).toBe(null)
  }
  expect(agentVerdict('git-agent', 'PowerShell', { command: `git commit -m @'\n${message}\n'@` }, AGENT)).toBe(null)
})

test('the git agent keeps a message in a variable of PowerShell', () => {
  const verdict = (command: string) => agentVerdict('git-agent', 'PowerShell', { command }, AGENT)
  expect(verdict("$msg = @'\nDon't\n'@\ngit commit -m $msg")).toBe(null)
  expect(verdict('$msg = "Fix it"; git commit -m $msg')).toBe(null)
  expect(verdict("$msg='Fix it'\ngit commit -m $msg")).toBe(null)
  for (const command of ['$x = npm test', '$x = ./build.ps1', '$x = & "./build.ps1"', '$x = "a" | npm test', '$x = "$(npm test)"', '"a"; npm test']) {
    expect(verdict(command)).toMatch(/implementer.*tester/)
  }
})

test("a terminal's command is read by the rules of both kinds of shell", () => {
  const verdict = (type: AgentType, command: string) => agentVerdict(type, 'mcp__terminal__run_in_terminal', { command }, AGENT)
  expect(verdict('implementer', 'echo \\"; git push; echo \\"')).toMatch(/git agent/)
  expect(verdict('implementer', 'echo "a\\"; git push')).toMatch(/git agent/)
  expect(verdict('implementer', 'npm test')).toBe(null)
  expect(verdict('explorer', 'git status')).toBe(null)
})

test('text written to a file is no command, but text given to a shell is', () => {
  const verdict = (command: string) => agentVerdict('implementer', 'Bash', { command }, AGENT)
  expect(verdict("cat > a.md <<'EOF'\ngit push\nEOF")).toBe(null)
  expect(verdict("bash <<'EOF'\ngit push\nEOF")).toMatch(/git agent/)
  expect(verdict("cat <<'EOF' | sh\ngit push\nEOF")).toMatch(/git agent/)
  expect(verdict('cat <<EOF\n$(git push)\nEOF')).toMatch(/git agent/)
  expect(verdict('powershell -enc ZwBpAHQA')).toMatch(/encoded/)
  // What only mentions git isn't git.
  for (const command of [
    'echo "git push" > notes.txt',
    'git ls-files | xargs grep git',
    'timeout 60 go test ./internal/git ./internal/x',
    'timeout 120 npx vitest run src/git --reporter=dot',
    'find src -name "*.ts" | xargs -I{} grep -n "git" {}',
    'git ls-files | xargs -n1 grep git src',
    'trap "rm -f a.tmp" EXIT',
    'if grep -q git a.txt; then npm test; fi',
    "npm test # don't git push",
    "echo it's",
  ]) {
    expect(verdict(command)).toBe(null)
  }
  expect(verdict("echo it's; git push")).toMatch(/quote/)
})

test("the agents' refusals say who does it instead", () => {
  const reason = (type: AgentType, [tool, input]: Call) => agentVerdict(type, tool, input, AGENT) ?? ''
  expect(reason('reviewer', edit('src/a.ts'))).toMatch(/implementer/)
  expect(reason('tester', edit('src/a.ts'))).toMatch(/test files.*implementer/)
  expect(reason('docs-writer', edit('src/a.ts'))).toMatch(/\.md.*implementer/)
  expect(reason('implementer', bash('git push'))).toMatch(/git agent/)
  const looks = [
    'echo, grep, rg, find, ls, cat, head, tail, wc, cut, sort, uniq, pwd',
    "`sed -n '10,40p' <file>`",
    'xargs only with echo, grep, ls, cat, head, tail, wc or cut',
    'Get-Content, Get-ChildItem, Get-Location, Select-String, Select-Object, Sort-Object, Measure-Object, Out-String, Write-Output and Test-Path',
  ]
  for (const type of ['explorer', 'git-agent'] as const) {
    for (const part of [...looks, 'An implementer or a tester runs the rest']) expect(reason(type, bash('npm test'))).toContain(part)
  }
  expect(reason('explorer', bash('git push'))).toContain(
    'git that looks (status, log, diff, show, blame, ls-files, rev-parse, grep, describe, merge-base, ls-tree, cat-file, check-ignore and branch --show-current; no `-c`)',
  )
  expect(reason('git-agent', bash('npm test'))).toMatch(/git, gh, glab/)
  expect(reason('analyst', ['AskUserQuestion', {}])).toMatch(/handover file/)
  expect(reason('analyst', ['Skill', { skill: 'master-session:master-agent' }])).toBe(MODE_REASON)
})

test('an agent reaches its own handover file however it is spelled, and no other', () => {
  const verdict = (file_path: string, at = AGENT) => agentVerdict('explorer', 'Write', { file_path }, at)
  for (const path of [
    'docs\\master-agent\\2026-12-29-a\\01-explorer.md',
    '/d/work/shop/docs/master-agent/2026-12-29-a/01-explorer.md',
    'D:/WORK/shop/docs/x/../master-agent/2026-12-29-a/01-explorer.md',
  ]) {
    expect(verdict(path)).toBe(null)
  }
  expect(verdict(`${REQUEST}/01-explorer.md/../02-analyst.md`)).toMatch(/own handover file/)
  expect(verdict(AGENT.report, { ...AGENT, report: '' })).toMatch(/own handover file/)
  // Where names differ by case, another case is another file.
  const linux = { cwd: '/srv/shop', folder: '/srv/shop', report: '/srv/shop/docs/master-agent/a/01-explorer.md' }
  expect(verdict('docs/master-agent/a/01-explorer.md', linux)).toBe(null)
  expect(verdict('docs/master-agent/a/01-Explorer.md', linux)).toMatch(/own handover file/)
})

// ---------- names ----------

test('a type is known by the name of the plugin and its own', () => {
  expect(TYPES).toEqual(['explorer', 'analyst', 'planner', 'implementer', 'tester', 'reviewer', 'docs-writer', 'git-agent'])
  expect(typeOf('master-session:tester')).toBe('tester')
  expect(typeOf('master-session:git-agent')).toBe('git-agent')
  for (const other of ['tester', 'other:tester', 'master-session:Explore', 'master-session:', '']) expect(typeOf(other)).toBe(null)
})

test('test files are known by folder or name, below the folder of the work', () => {
  const inShop = (path: string) => isTestFile(path, SHOP)
  const tests = [
    'tests/a.ts',
    'src/__tests__/a.ts',
    'src/test/java/A.java',
    'Shop.Tests/A.cs',
    'a.test.tsx',
    'a.spec.js',
    'test_a.py',
    'conftest.py',
    'a_test.go',
    'a_spec.rb',
    'ATest.java',
    'ATests.swift',
    'e2e/a.ts',
    '__snapshots__/a.snap',
    'src\\ATest.java',
    'ShopTests/Helper.swift',
    'src/commonTest/kotlin/H.kt',
    'src/iosTest/H.kt',
    'src/integrationTest/java/H.java',
    'src/androidUnitTest/H.kt',
    'ShopUITests/Helper.swift',
    'a_test.ts',
    'src/a.tests.ts',
    'cypress/support/commands.ts',
    '__fixtures__/a.json',
    'jest.setup.ts',
    `${SHOP}/tests/a.ts`,
  ]
  const others = [
    'src/a.ts',
    'src/latest.java',
    'src/contest.py',
    'src/Latests/a.ts',
    'src/contests/a.ts',
    'src/abTest/a.ts',
    'src/attestation/a.ts',
    'tests/../src/a.ts',
    'tests',
    `${OTHER}/tests/a.ts`,
  ]
  expect(tests.filter(path => !inShop(path))).toEqual([])
  expect(others.filter(inShop)).toEqual([])
  expect(isTestFile('D:/test/shop/src/a.ts', 'D:/test/shop')).toBe(false)
  expect(isTestFile('D:/test/shop/test/a.ts', 'D:/test/shop')).toBe(true)
})

test("a code host is known by its server or by its tools' names", () => {
  const hosts = [
    'mcp__github__create_branch',
    'mcp__plugin_gitlab_gitlab__search',
    'mcp__bitbucket__anything',
    'mcp__ccd_pr__set_auto_merge',
    `${UUID}get_commit`,
    `${UUID}pull_request_read`,
    `${UUID}create_merge_request`,
  ]
  const others = [`${UUID}create_branch`, `${UUID}getJiraIssue`, 'mcp__linear__list_issues', 'mcp__figma__get_metadata', 'get_commit', 'Read']
  expect(hosts.filter(tool => !isCodeHost(tool))).toEqual([])
  expect(others.filter(isCodeHost)).toEqual([])
})
