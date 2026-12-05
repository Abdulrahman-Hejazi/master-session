import { expect, test } from 'claude-code/testing'

import {
  ANALYSIS_REASON,
  EDIT_REASON,
  HIDDEN_REASON,
  NO_GIT_REASON,
  REGISTRY_REASON,
  VC_WRITE_REASON,
  formatRegistry,
  isReadOnlyVc,
  parseRegistry,
  shellVerdict,
  toolVerdict,
  type Folders,
} from '../hooks/guard'

const F: Folders = {
  cwd: 'D:/code/master',
  claudeDir: 'C:/Users/me/.claude',
  scratchDirs: ['C:/Users/me/AppData/Local/Temp/claude'],
  supportDirs: ['C:/Users/me/.claude', 'C:/Users/me/AppData/Local/Temp/claude'],
}

test('glab and gh: looking is allowed, acting is not', () => {
  for (const cmd of [
    'glab mr view 42 --comments',
    'glab mr list --assignee=@me',
    'glab ci status',
    'glab api projects/12/merge_requests/42/notes',
    'gh pr view 42 --comments',
    'gh -R owner/repo pr checks 42',
    'gh run view 123 --log',
    'gh api repos/o/r/pulls/42/comments',
    'gh api -X GET repos/o/r/pulls',
    'echo hi && gh pr list',
  ]) {
    expect(shellVerdict(cmd)).toBe(null)
  }
  for (const cmd of [
    'glab mr merge 42',
    'glab mr approve 42',
    'glab mr note 42 -m "lgtm"',
    'glab mr diff 42',
    'glab api -X POST projects/12/merge_requests/42/notes -f body=hi',
    'gh pr merge 42',
    'gh pr comment 42 --body hi',
    'gh pr diff 42',
    'gh api repos/o/r/issues/1/comments -f body=hi',
    'gh api --method=PATCH repos/o/r/pulls/1',
    'gh pr view 42; gh pr close 42',
  ]) {
    expect(shellVerdict(cmd)).toBe(VC_WRITE_REASON)
  }
  expect(isReadOnlyVc('gh', ['--help'])).toBe(true)
})

test('git and graphify stay blocked; other commands pass', () => {
  expect(shellVerdict('git status')).toBe(NO_GIT_REASON)
  expect(shellVerdict('cd repo && git log')).toBe(NO_GIT_REASON)
  expect(shellVerdict('"C:/Program Files/Git/bin/git.exe" diff')).toBe(NO_GIT_REASON)
  expect(shellVerdict('graphify query x')).toBe(NO_GIT_REASON)
  expect(shellVerdict('ls docs')).toBe(null)
  expect(shellVerdict('echo digit')).toBe(null)
})

test('edits: Markdown in docs/, memory, notes and scratchpads only', () => {
  const edit = (file_path: string) => toolVerdict('Write', { file_path }, F)
  expect(edit('docs/plans/2026-12-05-x.md')).toBe(null)
  expect(edit('D:\\code\\master\\docs\\a.md')).toBe(null)
  expect(edit('C:/Users/me/.claude/projects/p/memory/x.md')).toBe(null)
  expect(edit('C:/x/side-session-notes/local_1/notes.md')).toBe(null)
  expect(edit('D:/repo/src/side-session-notes/x.ts')?.startsWith(EDIT_REASON)).toBe(true)
  expect(edit('/d/code/master/docs/b.md')).toBe(null)
  expect(edit('C:/Users/me/AppData/Local/Temp/claude/s/1/scratchpad/a.py')).toBe(null)
  expect(edit('src/app.ts')?.startsWith(EDIT_REASON)).toBe(true)
  expect(edit('docs/../src/a.md')?.startsWith(EDIT_REASON)).toBe(true)
  expect(edit('docs/script.sh')?.startsWith(EDIT_REASON)).toBe(true)
  expect(toolVerdict('Edit', {}, F)?.startsWith(EDIT_REASON)).toBe(true)
})

test('reads and searches: docs and Claude folders only', () => {
  expect(toolVerdict('Read', { file_path: 'D:/repo/README.md' }, F)).toBe(null)
  expect(toolVerdict('Read', { file_path: 'C:/Users/me/.claude/settings.json' }, F)).toBe(null)
  expect(toolVerdict('Read', { file_path: 'D:/repo/src/Foo.java' }, F)?.startsWith(ANALYSIS_REASON)).toBe(true)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', glob: '*.md' }, F)).toBe(null)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'docs' }, F)).toBe(null)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo' }, F)).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Glob', { pattern: '**/*' }, F)).toBe(null)
})

test('second review: wrappers, prefixes, the registry and code-returning api paths', () => {
  // Wrappers and prefix words with flags.
  expect(shellVerdict('bash -c "git log"')).toBe(NO_GIT_REASON)
  expect(shellVerdict('cmd /c git status')).toBe(NO_GIT_REASON)
  expect(shellVerdict('powershell -NoProfile -Command "gh pr merge 1"')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('eval "git log"')).toBe(NO_GIT_REASON)
  expect(shellVerdict('timeout 5 git log')).toBe(NO_GIT_REASON)
  expect(shellVerdict('echo 1 | xargs -n1 gh pr merge')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('npx graphify query x')).toBe(NO_GIT_REASON)
  expect(shellVerdict('g=git; $g status')).toBe(NO_GIT_REASON)
  expect(shellVerdict('bash -c "ls docs"')).toBe(null)
  // The registry is the user's.
  expect(shellVerdict("Set-Content ~/.claude/master-sessions.txt ''")).toBe(REGISTRY_REASON)
  expect(shellVerdict('echo > C:/Users/me/.claude/master-sessions.txt')).toBe(REGISTRY_REASON)
  expect(shellVerdict('echo master-session-register')).toBe(null)
  // api calls that hand back diffs or code.
  expect(shellVerdict('glab api projects/1/merge_requests/42/changes')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api repos/o/r/commits/abc123')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api search/code?q=secret')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('glab api "projects/1/search?scope=blobs&search=x"')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api repos/o/r/commits')).toBe(null)
  // --help counts only at the end.
  expect(shellVerdict('gh pr comment 1 --body -h')).toBe(VC_WRITE_REASON)
  expect(isReadOnlyVc('gh', ['pr', 'comment', '1', '-h', '--body', 'x'])).toBe(false)
  expect(isReadOnlyVc('glab', ['release', 'create', '--help'])).toBe(true)
  expect(shellVerdict('glab release create --help 2>&1 | head -45')).toBe(null)
})

test('third review: wrapper flags, braces, aliases, headers, settings and Skill off', () => {
  // Wrapper flags no longer hide the command.
  expect(shellVerdict('bash -lc "git log"')).toBe(NO_GIT_REASON)
  expect(shellVerdict('bash -x -c "git log"')).toBe(NO_GIT_REASON)
  expect(shellVerdict('cmd /s /c "git status"')).toBe(NO_GIT_REASON)
  expect(shellVerdict('powershell -ExecutionPolicy Bypass -Command "gh pr merge 1"')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('powershell -EncodedCommand ZwBpAHQA')).toBe(HIDDEN_REASON)
  // Braced variables and aliases.
  expect(shellVerdict('g=git; ${g} log')).toBe(NO_GIT_REASON)
  expect(shellVerdict('alias g=git; g log')).toBe(NO_GIT_REASON)
  expect(shellVerdict('Set-Alias g git; g log')).toBe(NO_GIT_REASON)
  expect(shellVerdict('gh pr list --state=open')).toBe(null)
  expect(shellVerdict('command -v git')).toBe(null)
  // Diffs asked for by header, and GitLab's other diff paths.
  expect(shellVerdict('gh api --header=Accept:application/vnd.github.diff repos/o/r/pulls/1')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api -H "Accept: application/vnd.github.patch" repos/o/r/pulls/1')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('glab api projects/1/merge_requests/2/raw_diffs')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('glab api projects/1/merge_requests/2/versions/3')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('glab api projects/1/repository/commits/abc123')).toBe(null)
  // Looking that used to be refused.
  expect(shellVerdict('gh label list')).toBe(null)
  expect(shellVerdict('glab mr approvers 42')).toBe(null)
  expect(shellVerdict('gh run watch 123')).toBe(null)
  // The plugin and its settings are the user's.
  expect(shellVerdict('claude plugin disable master-session')).toBe(REGISTRY_REASON)
  expect(shellVerdict("Set-Content ~/.claude/settings.json '{}'")).toBe(REGISTRY_REASON)
  expect(toolVerdict('Skill', { skill: 'master-session:master-session', args: 'off' }, F)).toBe(REGISTRY_REASON)
  expect(toolVerdict('Skill', { skill: 'master-session:master-session', args: '' }, F)).toBe(null)
  // Grep: what the path is on disk decides, when known.
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo/Dockerfile', glob: '*.md' }, F, 'file')).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/code/billing.api', glob: '*.md' }, F, 'dir')).toBe(null)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo/README.md' }, F, 'file')).toBe(null)
})

test('fourth review: glob over type, PowerShell capture, encoded prefixes, wrapper values', () => {
  // A code glob beats a doc type in ripgrep.
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', type: 'md', glob: '*.java' }, F, 'dir')).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', type: 'md' }, F, 'dir')).toBe(null)
  // Capturing a command's output still runs it.
  expect(shellVerdict('$r = gh pr merge 1')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('$out = git log')).toBe(NO_GIT_REASON)
  expect(shellVerdict('$d = gh pr diff 1')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('$prs = gh pr list --json number')).toBe(null)
  expect(shellVerdict(String.raw`$gh = "C:\Program Files\GitHub CLI\gh.exe"; & $gh pr view 1`)).toBe(null)
  // Encoded commands: PowerShell's prefixes only.
  expect(shellVerdict('pwsh -enco ZwBpAHQA')).toBe(HIDDEN_REASON)
  expect(shellVerdict('powershell -EncodedComm ZwBpAHQA')).toBe(HIDDEN_REASON)
  expect(shellVerdict('bash -e -c "ls docs"')).toBe(null)
  // Wrapper flags that take a value.
  expect(shellVerdict('bash -o pipefail -c "git log"')).toBe(NO_GIT_REASON)
  expect(shellVerdict(String.raw`pwsh -WorkingDirectory C:\x -Command "gh pr merge 1"`)).toBe(VC_WRITE_REASON)
  expect(shellVerdict('cmd /v:on /c "git status"')).toBe(NO_GIT_REASON)
})

test('registry: stale and malformed lines drop, the rest round-trips', () => {
  const text = 'abcdefgh-1\t2026-12-01\nold-session-1\t2026-10-01\nbad\t2026-12-01\n'
  const entries = parseRegistry(text, '2026-12-05')
  expect([...entries.keys()]).toEqual(['abcdefgh-1'])
  expect(formatRegistry(entries)).toBe('abcdefgh-1\t2026-12-01\n')
})

test('in a registered master the hook refuses reading code', async ($, on) => {
  const REGISTERED = ['abcdefgh-1', '2099-01-01'].join(String.fromCharCode(9)) + String.fromCharCode(10)
  on('session.id', () => ({ value: 'abcdefgh-1' }))
  on('session.cwd', () => ({ value: 'D:/code/master' }))
  on('clock.now', () => ({ value: Date.parse('2026-12-05T12:00:00Z') }))
  on('env.get', () => ({ value: undefined }))
  on('fs.read', (_, e, next) =>
    e.path.endsWith('master-sessions.txt') ? { value: REGISTERED } : next(e),
  )

  const refused = await $.tool.call({ tool: 'Read', file_path: 'D:/nowhere/src/Foo.java' })
  expect(refused.deny?.startsWith(ANALYSIS_REASON)).toBe(true)
})

test('review and real-command cases', () => {
  // Words inside a search pattern or a path are not commands.
  expect(shellVerdict('grep -n "glab" docs/notes.md')).toBe(null)
  expect(shellVerdict(String.raw`grep -n -i "glab\|gh\b\|git\b" docs/a.md`)).toBe(null)
  expect(shellVerdict('echo "no git yet"')).toBe(null)
  expect(shellVerdict('ls docs/git')).toBe(null)
  // Looking that used to be refused.
  expect(shellVerdict('gh repo list --limit 100')).toBe(null)
  expect(shellVerdict('glab release create --help')).toBe(null)
  expect(shellVerdict('gh status')).toBe(null)
  expect(shellVerdict(String.raw`& "C:\Program Files\GitHub CLI\gh.exe" pr list`)).toBe(null)
  expect(shellVerdict(String.raw`$gh = "C:\Program Files\GitHub CLI\gh.exe"; & $gh auth status; & $gh repo list`)).toBe(null)
  // Still caught.
  expect(shellVerdict('cd repo && git status')).toBe(NO_GIT_REASON)
  expect(shellVerdict('echo $(git rev-parse HEAD)')).toBe(NO_GIT_REASON)
  expect(shellVerdict(String.raw`C:\git\bin\git.exe status`)).toBe(NO_GIT_REASON)
  expect(shellVerdict('for f in a b; do gh pr merge $f; done')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('$gh = "C:/Program Files/GitHub CLI/gh.exe"; & $gh pr merge 1')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api repos/o/r/issues/1/comments -fbody=hi')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api repos/o/r/contents/src/Foo.java')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('gh api repos/o/r/pulls/1/files')).toBe(VC_WRITE_REASON)
  expect(shellVerdict('glab api projects/1/repository/files/a.ts/raw')).toBe(VC_WRITE_REASON)
  // Grep globs that only pretend to keep to docs.
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', glob: '!*.md' }, F)).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', glob: '{*.ts,*.md}' }, F)).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', glob: '**/*.md' }, F)).toBe(null)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo/README.md' }, F)).toBe(null)
  // A file named outright is searched whatever the glob or type says.
  expect(toolVerdict('Grep', { pattern: '.', path: 'D:/repo/src/Main.java', glob: '*.md' }, F)).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Grep', { pattern: '.', path: 'D:/repo/src/Main.java', type: 'md' }, F)).toBe(ANALYSIS_REASON)
  expect(toolVerdict('Grep', { pattern: 'x', path: 'D:/repo', type: 'md' }, F)).toBe(null)
  // Home-relative paths resolve.
  expect(toolVerdict('Read', { file_path: '~/.claude/settings.json' }, { ...F, home: 'C:/Users/me' })).toBe(null)
})
