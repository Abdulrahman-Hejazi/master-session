# Master Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a second mode, master agent: a master that only plans, and eight types of agents that do the work and hand it over in Markdown files.

**Architecture:** The mode has its own skill, agent files, session list and guard rules. Inside the code it is called the *crew*. `crew-guard.ts` holds the rules as pure functions, `crew-mode.ts` the list and the user's choice, `crew.ts` the agents at work and the events that follow them. The existing modules only gain calls that do nothing while the mode is off.

**Tech Stack:** Claude Code hooks module in TypeScript/TSX, `claude-code/testing`, no dependencies.

**Status:** APPROVED 2026-12-29
**Spec:** `docs/superpowers/specs/2026-12-29-master-agent-design.md`

## Global Constraints

- Master session doesn't change, apart from its git rules (Task 2): not its command, guard answers, notes to the model, `~/.claude/master-sessions.txt` or `/subs` text. No existing test is edited. If one would have to be, stop and ask the user.
- In a session in neither mode nothing changes, and the eight types aren't offered.
- Types: `explorer`, `analyst`, `planner`, `implementer`, `tester`, `reviewer`, `docs-writer`, `git-agent`, dispatched as `master-session:<type>`.
- Models: Opus for analyst, planner, implementer, tester, reviewer. Sonnet for docs-writer and git-agent. Haiku for explorer.
- Handover files: `docs/master-agent/<yyyy-mm-dd>-<topic>/<nn>-<type>.md` in the folder the master was started in; `00-plan.md` is the master's.
- The plugin holds no git rules. It only keeps git changes with the git agent.
- No model calls and no network from the plugin. If the guard itself fails, the call goes through.
- Helpers that take `$` across files are `function` declarations, not arrow functions, or the module doesn't load.
- Work on branch `master-agent`. **Approval of this plan allows the commits it names, on that branch only. It allows no push and no merge.** No Claude or Anthropic attribution in any commit.
- No private path, client or project name in any file: write `<home>` and `<work>`.
- Checks for every task, from the repo root in Git Bash: `"$CLAUDE_CODE_EXECPATH" plugin test .` (all pass; edit no file while it runs) and `"$CLAUDE_CODE_EXECPATH" plugin validate .` (passes with the 2 known warnings).

## Review Focus

1. The same handover file spelled another way (`\`, `/c/`, `..`, another case on Windows): an agent still reaches its own, and never another's. (Task 4)
2. Two briefs that name the same handover file, or one that exists already: the second is refused, so no work is overwritten. (Task 5)
3. The mode is turned off, or the way agents work is changed, while agents are at work: their limits hold until they end. (Tasks 5, 6)
4. The box is dismissed, or answered in the user's own words: no agent starts, and the box comes again with the next one. (Tasks 3, 5)
5. A session is on both lists, as an older version of the plugin can leave it: one mode holds, the stricter master agent. (Task 6)

## Files

| File | Responsibility |
| --- | --- |
| `types/index.d.ts` | Adds `AgentType`, `AgentMode`, `Member`, `Group.crew`, `LiveStatus.report`, the state key `crew` |
| `hooks/crew-mode.ts` (new) | The mode's own list, and asking how agents work |
| `hooks/crew-guard.ts` (new) | Pure: what the master and each type may do |
| `hooks/crew.ts` (new) | Briefs, the agents at work, their events, and how they show |
| `agents/<type>.md` (new, 8) | Each type's instructions and model |
| `skills/master-agent/SKILL.md` (new) | The master's rules |
| `hooks/guard.ts` | Only adds `export` to `toolOf`, `toolVariables`, `WRAPPERS` |
| `hooks/register.tsx` | Wiring: commands, note, guard, opening the pane |
| `hooks/watch.ts`, `hooks/publish.ts`, `hooks/pane.tsx`, `hooks/summary.ts` | Agents as circles, their details, `/subs` |
| `skills/master-session/SKILL.md` | Git rules only |

---

### Task 0: Prove the risky parts in a real session (throwaway)

**Files:** Create a mod in the folder the `plugin-authoring` skill names (load that skill first), not in the repo. Create `docs/superpowers/plans/2026-12-29-master-agent-findings.md`.

**Produces:** the findings file. Tasks 3, 5 and 6 follow its answers.

- [ ] **Step 1:** Commit the spec and this plan: `Add the master agent design and plan`.
- [ ] **Step 2:** Build the mod with two agent files (`one`, `two`, both Haiku) and hooks that log each event below. Run what can be run with `"$CLAUDE_CODE_EXECPATH" -p --plugin-dir <mod>`; ask the user for the parts that need a click.
- [ ] **Step 3:** Answer in the findings file, each with what was tried and what was seen:
  1. **Holding an agent.** Does `{ block: '…' }` from `classic.SubagentStop` make it go on, also when it ends through its hand-back tool? If not: does refusing the hand-back tool's `tool.call` do it? Does `agent.report` come after the last stop, for a finished, a failed and a stopped agent?
  2. **More work.** Does `SendMessage` to a finished agent wake it with its memory, right away and 10 minutes later? Which events come, and with which `agentId`?
  3. **The box.** From a `command.run` hook and from an `agent.spawn` hook, does `$.tool.call({ tool: 'AskUserQuestion', questions })` show a box with descriptions, and what does it answer when picked, typed and dismissed? If it doesn't: the same for `$.ui.ask`. Then the same on the phone.
  4. **Hidden types.** With `agent.offer` answering `{ isOffered: false }`, does the model see the types in the list? Do they appear at the next turn once it answers `true`?
  5. **Who calls.** Is `tool.call`'s `agentId` the one `agent.spawn` answered? Does a prompt changed in `agent.spawn` reach the agent, and does `background: true` set there hold? Does `disallowedTools` in the agent's file hold?
  6. **/clear.** Do running agents go on, and does `$.agent.list()` still have them?
- [ ] **Step 4: Gate.** If holding, more work, the box or hiding can't be done at all, stop and bring it to the user. Otherwise write the chosen way for each at the top of the findings.
- [ ] **Step 5:** Delete the mod. Commit: `Record what master agent can rely on`.

### Task 1: Pin master session as it is

**Files:** Create `tests/unchanged.test.ts`. No other file changes.

**Consumes:** `world`, `SUB`, `starts`, `record`, `status`, `REGISTRY` from `tests/world.ts`.

- [ ] **Step 1: Write the tests** against today's code, for a registered master, a sub-session and a session in neither mode:
  - **Guard:** a table of calls through `$.tool.call`, each with its exact answer: `Edit` of `src/a.ts` and of `docs/a.md`; `Read` of `src/a.ts`, `a.txt` and `a.pdf`; `Grep` with and without `*.md`; `Bash` `git status`, `gh pr view 1`, `ls`; `Agent` with `Explore`. In the master, also the same calls with an `agentId`. In the other two nothing is refused.
  - **Notes:** the exact `sections` of `$.prompt.compose`.
  - **`/subs`:** the exact text with two sub-sessions, and with a subagent running (it isn't counted).
  - **Diagram:** with a subagent running in the master, `drawDiagram` is given the sub-sessions alone; the subagent shows in the details.
  - **The list:** `/master-session:master-session` and `off` write exactly today's `id\tdate` lines.
- [ ] **Step 2:** Run the suite. Expected: all pass, since nothing changed yet. A test that fails describes master session wrongly: correct the new test, never the code.
- [ ] **Step 3:** Commit: `Hold master session's behaviour in tests`. From here on this file may not change.

### Task 2: Git rules are the user's, in master session

**Files:** Modify `skills/master-session/SKILL.md`, `README.md`.

- [ ] **Step 1:** In section 2 remove the bullet that starts "`docs/` stays out of git" and replace the paragraph "**The git rules**, wherever…" with:

```markdown
**Git rules are the user's.** This skill brings none. A sub-session follows the user's `CLAUDE.md`
and the project's, and asks the user itself when a rule says to ask. In a brief, pass on what the
user said about git here, in their words, and add no rule of your own. When a sub-session works in
the folder that holds your `docs/`, tell it which files there are yours: unless the user wants them
committed, it leaves them out.
```

- [ ] **Step 2:** In section 5 replace "the git rules (section 2)" by "what the user said about git (section 2)", in both places. Section 1 stays as it is: the master runs no `git`.
- [ ] **Step 3:** In the README add "Git rules" after "Start", saying that the plugin brings none and where to write them, with this example:

```markdown
# Git
- Ask me before every commit, push and merge.
- Follow the repository's branch policy.
- Keep the plans and notes in `docs/` out of git.
```

- [ ] **Step 4:** `grep -n -i "git rules\|out of git\|git-ignored" skills/master-session/SKILL.md` shows only the new paragraph. Run the checks. Commit on its own: `Leave master session's git rules to the user`.

### Task 3: The mode and the user's choice

**Files:** Create `hooks/crew-mode.ts`, `tests/crew-mode.test.ts`. Modify `types/index.d.ts`.

**Consumes:** `configDir`, `knownSiblings` (`sessions.ts`); `dayOf`, `isSessionId`, `MAX_AGE_DAYS` (`guard.ts`).

**Produces:**

```ts
// types/index.d.ts
export type AgentMode = 'keep' | 'task'
// hooks/crew-mode.ts; 'ask' is on, with no choice made yet
export type CrewMode = AgentMode | 'ask'
export function parseCrew(text: string, today: string): Map<string, { day: string; mode: CrewMode }>
export function formatCrew(entries: Map<string, { day: string; mode: CrewMode }>): string
export function readChoice(answer: string): AgentMode | null
export async function crewMode($: EngineInterface): Promise<CrewMode | null>       // null: the mode is off
export async function setCrewMode($: EngineInterface, mode: CrewMode | null): Promise<void>
export async function renewCrewMode($: EngineInterface): Promise<void>
export async function askMode($: EngineInterface): Promise<AgentMode | null>       // saves what was picked
```

The list is `<config dir>/master-agents.txt`, one `id\tyyyy-mm-dd\tmode` line each, sorted by id. `/clear`, renewing once a day and the 30 days work as `isRegistered`, `renewIfStale` and `setMaster` do in `register.tsx`.

- [ ] **Step 1: Failing tests.**
  - `parseCrew`: keeps a good line; drops a mode that isn't `keep`, `task` or `ask`, a line of two fields, and one 31 days old. `formatCrew(parseCrew(text))` is `text`.
  - `readChoice`: `Keep them` → `keep`; `Per task` → `task`; `''`, `maybe later` → `null`.
  - `crewMode`: no file → `null`; this session's id → its mode; an earlier conversation of the same app session → its mode; another session → `null`.
  - `setCrewMode($, null)` takes this session and its earlier conversations off, and leaves other lines. When this session isn't on the list, nothing is written, so a master session never creates the file. `master-sessions.txt` is never written.
  - `askMode`: asks once, header `Agents`, question `How should agents work in this session?`, options `Keep them` (`Each agent stays and remembers its work until the session ends`) and `Per task` (`Each agent does one task, writes its file and is gone`), one to pick. The one in force has ` (on now)` after its description. Picked → saved and answered. Dismissed, or in the user's own words → `null`, and the list keeps the mode it had.
- [ ] **Step 2:** Run: FAIL, `hooks/crew-mode` not found.
- [ ] **Step 3:** Implement. The box is asked in the way finding 3 chose.
- [ ] **Step 4:** Run the checks: pass. Commit: `Add master agent's session list and the choice of how agents work`.

### Task 4: What the master and each type may do

**Files:** Create `hooks/crew-guard.ts`, `tests/crew-guard.test.ts`. Modify `types/index.d.ts` (`AgentType`), `hooks/guard.ts` (three `export`s).

**Consumes:** `norm`, `under`, `segments`, `toolOf`, `toolVariables`, `WRAPPERS`, `EDIT_TOOLS`, `editTargets`, `isReadOnlyVc` from `guard.ts`.

**Produces:**

```ts
export const TYPES: readonly AgentType[]
export function typeOf(agentType: string): AgentType | null                  // 'master-session:tester' → 'tester'
export type MasterAt = { cwd: string; home?: string; ownMaster: string | null; agents: string[] }  // agents: ids and names it may write to
export function masterVerdict(tool: string, input: Record<string, unknown>, at: MasterAt): string | null
/** cwd: the master's folder. folder: where the brief sends the agent. report: its handover file, absolute, '' when unknown. */
export type AgentAt = { cwd: string; home?: string; folder: string; report: string }
export function agentVerdict(type: AgentType, tool: string, input: Record<string, unknown>, at: AgentAt): string | null
export function isTestFile(path: string, folder: string): boolean
export function isCodeHost(tool: string): boolean
```

Every refusal starts with `Master agent: ` and says who does it instead, such as `Master agent: the master doesn't open code. Give this to an explorer or an analyst.`

- [ ] **Step 1: Failing tests for `masterVerdict`**, as a table:

| Call | Answer |
| --- | --- |
| `Read`, `Write`, `Edit` of `README.md`, `docs/x/00-plan.md`, a memory file `.md` | allowed |
| `Read` of an agent's handover file | allowed |
| `Write`, `Edit` of `docs/master-agent/<any>/01-explorer.md` | refused |
| `Read` of `.txt`, `.pdf`, `.png`, `.ts`, `Dockerfile`, a folder | refused |
| `Edit` of `.ts`, `.txt`; `NotebookEdit` | refused |
| `Grep` with glob `*.md` or `**/*.md`, type `md`, or path `docs/a.md` | allowed |
| `Grep` with no glob, glob `*.ts` or `{*.ts,*.md}`, path `src/a.ts` with glob `*.md` | refused |
| `Glob` `**/*.md` | allowed |
| `Glob` `**/*`, `src/**`, `*.{md,ts}`; `LSP` | refused |
| `Bash` `ls`, `echo hi`, `git status`; `PowerShell`; `Monitor`; any `mcp__terminal__…` but `read_terminal`; `mcp__Claude_Browser__preview_start` with a `name`, which starts a server | refused |
| `Agent` with one of the eight types | allowed |
| `Agent` with `Explore`, with no type, or with `isolation: 'remote'`; `Workflow` | refused |
| `SendMessage` to one of `agents`, or to `ownMaster` | allowed |
| `SendMessage` and `mcp__ccd_session_mgmt__send_message` to any other session | refused |
| `mcp__ccd_session__start_session`, `mcp__ccd_session__hand_off_to_session`, `EnterWorktree` | refused |
| `Skill` `master-session:master-agent` or `master-session:master-session` with any arguments | refused |
| `Skill` `master-session:master-agent` without arguments, `AskUserQuestion`, `TaskStop`, a Jira or Slack tool | allowed |
| `mcp__github__get_commit`, `mcp__<uuid>__get_file_contents`, `mcp__gitlab__list_merge_requests` | refused |

- [ ] **Step 2: Failing tests for `agentVerdict`:**

| Call | explorer, analyst, planner, reviewer | implementer | tester | docs-writer | git-agent |
| --- | --- | --- | --- | --- | --- |
| Write its own handover file | yes | yes | yes | yes | yes |
| Write another handover file, or `00-plan.md` | no | no | no | no | no |
| Edit `src/a.ts` | no | yes | no | no | no |
| Edit `tests/a.test.ts` | no | yes | yes | no | no |
| Edit `README.md`, `notes.txt` | no | yes | no | yes | no |
| The same three edits in a folder other than the brief's | no | yes | no | `.md`, `.txt` | no |
| `git log -3`, `git -C ../x diff`, `cd x && git status` | yes | yes | yes | yes | yes |
| `git commit -m x`, `git push`, `bash -c "git push"` | no | no | no | no | yes |
| `git log 2>&1`, `git log 2>/dev/null` | yes | yes | yes | yes | yes |
| `git diff > a.txt` | no | yes | yes | no | no |
| `git log --output=a`, `git -c alias.x=!sh x` | no | no | no | no | no |
| `npm test`, `./gradlew build` | no | yes | yes | no | no |
| `cat a.ts`, `git log \| sh` | no | yes | yes | no | no |
| `gh pr view 1` | no | yes | yes | no | yes |
| `gh pr merge 1` | no | no | no | no | yes |
| A code host's connector | no | no | no | no | yes |

  Claude Code's own permission question covers other folders, so the plugin adds no check there. For all: `Read`, `Grep`, `Glob` pass; `Agent`, `Workflow`, `AskUserQuestion`, `Skill` of either mode, starting a session and messaging one are refused; so are edits and commands that name `master-agents.txt` or `master-sessions.txt`. Looking is `status`, `log`, `diff`, `show`, `blame`, `ls-files`.
- [ ] **Step 3: Failing tests for spelling** (Review Focus 1): with the report `D:/work/shop/docs/master-agent/2026-12-29-a/01-explorer.md` and that `cwd`, writing `docs\master-agent\2026-12-29-a\01-explorer.md`, `/d/work/shop/docs/…/01-explorer.md` and `D:/WORK/shop/docs/x/../master-agent/…` is allowed; `…/01-explorer.md/../02-analyst.md` is refused.
- [ ] **Step 4: Failing tests for `isTestFile`**, counted below `folder` only. Yes: `tests/a.ts`, `src/__tests__/a.ts`, `src/test/java/A.java`, `Shop.Tests/A.cs`, `a.test.tsx`, `a.spec.js`, `test_a.py`, `conftest.py`, `a_test.go`, `a_spec.rb`, `ATest.java`, `ATests.swift`, `e2e/a.ts`, `__snapshots__/a.snap`. No: `src/a.ts`, `src/latest.java`, `src/contest.py`, `src/attestation/a.ts`, and `D:/test/shop/src/a.ts` in the folder `D:/test/shop`.
- [ ] **Step 5:** Run: FAIL. Implement. For looking types and the git agent every command in the line must be an allowed one or `cd`, so a pipe into anything else is refused. For implementer and tester only `git`, `gh` and `glab` are judged; behind a `WRAPPERS` tool, drop its leading flags and judge the rest the same way. `isCodeHost` matches a server named `github`, `gitlab` or `bitbucket`, or one of the GitHub and GitLab servers' own tool names, listed whole in the file, so that a design tool's `create_branch` passes unless its server matches.
- [ ] **Step 6:** Run the checks: pass, `tests/guard.test.ts` untouched. Commit: `Add the rules for master agent and its eight types`.

### Task 5: Agents at work

**Files:** Create `hooks/crew.ts`, `tests/crew.test.ts`. Modify `types/index.d.ts`.

**Consumes:** Tasks 3 and 4.

**Produces:**

```ts
// types/index.d.ts; state key `crew: Shaped<Member[]>`, shape 'crew-1'
export type Member = {
  id: string; type: AgentType; task: string            // task: the Agent call's description
  address: string                                      // the name SendMessage knows it by, or ''
  folder: string; report: string                       // both absolute
  state: 'working' | 'idle' | 'failed'; isGone: boolean // gone: can't be given more
  isMissing: boolean; reminders: number
  startedAt: number; endedAt: number | null
  context: LiveStatus['context']; messages: LiveMessage[]
}
// hooks/crew.ts
export const REMINDERS = 2
export const FULL_PERCENT = 70
export const GONE_MS = 60_000
export function readBrief(prompt: string): { report: string; folder: string } | null
export function briefVerdict(type: AgentType, prompt: string, cwd: string, home: string | undefined, taken: string[]): { deny: string } | { report: string; folder: string; prompt: string }
export async function members($: EngineInterface): Promise<Member[]>
export async function memberOf($: EngineInterface, agentId: string): Promise<{ type: AgentType; member?: Member } | null>
export async function letGo($: EngineInterface): Promise<void>        // keep → task
export function hookCrew(on: Parameters<Register>[0]): void
```

A brief has two lines of its own, `Folder: <path>` and `Handover file: <path>`. `briefVerdict` makes both absolute in the prompt it answers, so an agent in another folder writes to the right place. `memberOf` falls back to `$.agent.list()` for an agent that isn't noted yet, once an id.

- [ ] **Step 1: Failing tests for briefs.** Refused, each with a reason that shows the missing line or the right form: no `Handover file:`; no `Folder:`; a file outside `docs/master-agent/`; `01-tester.md` for an explorer; number `00`; a path in `taken`. Accepted: relative and absolute paths; `docs-writer` with `05-docs-writer.md`; earlier handover files named elsewhere in the brief don't count.
- [ ] **Step 2: Failing tests for starting** (`$.agent.spawn` over a test hook that answers `agentId: 'a1'`):
  - Mode off: nothing is touched. A fork the person starts (`tool_use_id: ''`) passes in any mode.
  - Another type, a workflow's agent, or a start from inside an agent: refused.
  - `ask`: the box comes; picked → it starts; dismissed → refused with `Master agent: the user hasn't chosen how agents work yet, so no agent starts. The box comes again with the next one.`
  - A handover file on disk already, or named by another member: refused, and the reason says to take the next number.
  - Accepted: the agent gets the changed prompt, runs in the background, and is a `working` member with one `sent` message.
- [ ] **Step 3: Failing tests for ending.**
  - Stopping without its file (missing or empty): held with `Write your handover file first: <path>. It needs these parts: Asked, Done or found, Proof, Open questions, Next.`, twice; the third time it ends, `isMissing`.
  - With the file: ends at once. An agent that isn't a member is never held.
  - `agent.report` marks the end. `completed`, mode `keep`: `idle`, not gone. Gone: mode `task`, any reviewer, and a failed or stopped agent. The state is `failed` for `failed`.
  - Without its file, the report to the master ends in `No handover file: <path> is missing. Tell the user what is missing.`, also for a failed or stopped agent.
- [ ] **Step 4: Failing tests for more work** (`SendMessage` from the master):
  - To a working member: passes as it is.
  - To an idle one: needs a new brief as in Step 1; then it is `working` with the new file and `reminders: 0`.
  - Gone: refused, `Master agent: this agent is gone. Start a new one and name the files it should read.` At 70% of its context or more: refused, and the reason says so. The context is what `$.agent.list()` said when it ended.
- [ ] **Step 5: Failing tests for changes at work** (Review Focus 3): `letGo` makes idle members gone and leaves working ones, which are gone once they end; from `task` to `keep`, a working member stays after its end and a gone one stays gone. After `/clear` only working members are left, and they are gone once they end. `agent.offer` answers `isOffered: false` for the eight types while the mode is off, and leaves other types alone.
- [ ] **Step 6:** Run: FAIL. Implement, holding an agent in the way finding 1 chose. Every hook that fails passes its event on.
- [ ] **Step 7:** Run the checks: pass. Commit: `Follow master agent's agents from brief to handover`.

### Task 6: Commands, instructions and wiring

**Files:** Create `skills/master-agent/SKILL.md`, the eight `agents/*.md`, `tests/crew-register.test.ts`. Modify `hooks/register.tsx`.

**Consumes:** `crewMode`, `setCrewMode`, `renewCrewMode`, `askMode`; `masterVerdict`, `agentVerdict`; `members`, `memberOf`, `letGo`, `hookCrew`.

- [ ] **Step 1: Failing tests for the commands.**
  - `/master-session:master-agent`: the list says `ask`, this session leaves `master-sessions.txt`, the box comes, the skill runs. Run again while on: the box comes again.
  - `off`: this session leaves the list, the skill doesn't run, and the answer is `Master agent is off here. Agents still at work finish their task within their limits.` When the list can't be written: `Could not update ~/.claude/master-agents.txt, so master agent is still on.`
  - `/master-session:master-session` takes this session off `master-agents.txt`, and otherwise does what Task 1 holds.
  - `/agent-mode keep` → `Agents now stay and remember their work until the session ends.` `/agent-mode task` → `Each agent now does one task and is gone. Waiting agents were let go; those at work finish first.` `/agent-mode` → asks the box, then answers with the matching line, or `Nothing changed: agents work <"Keep them" | "Per task">.` when dismissed. Another word → `Use /agent-mode keep or /agent-mode task.` With the mode off → `Master agent isn't on here. Turn it on with /master-session:master-agent.`
  - `/agent-mode` is registered with the hint `[keep | task]` and answers while the session is busy.
- [ ] **Step 2: Failing tests for the guard and the note.**
  - Mode on: a call without `agentId` gets `masterVerdict`, with the session that started this one (`findMe`) as `ownMaster`, one of a member's gets `agentVerdict`, one of an agent of another type passes.
  - `echo master-session-register` from the master or an agent is refused, and nothing is written.
  - Mode off while a reviewer is at work: its `Edit` is still refused (Review Focus 3).
  - On both lists: `Read` of `a.txt` is refused, as master agent does, and only master agent's note is added (Review Focus 5).
  - `master-agents.txt` can't be read, or a rule throws: the call goes through.
  - `prompt.compose` adds `master-session:agents` while the mode is on, says in it how agents work now, and renews the date once a day. A sub-session keeps its own note as well.
- [ ] **Step 3:** Run: FAIL. Implement. The new checks stand before master session's in the one `tool.call` hook, whose own lines stay as they are. The note:

```
# Master agent
This session is in master agent mode. Follow the master-agent skill: load it with the Skill tool now
if it is not loaded yet. You plan, hand out work and answer the user; you open and edit only .md files
and run no command. Agents in this session: <kept until the session ends | one task each | not chosen yet>.
```

- [ ] **Step 4:** Write `skills/master-agent/SKILL.md`, at most 170 lines, triggering only in this mode. It covers, from the spec: the master's limits; choosing the order, with the table of examples, and changing it (the user's order wins; on approved large work it asks before adding or dropping a type); never two agents on the same files at once; another model when the user asks for one; `00-plan.md` and its status line; large and small work; the brief, whose folder is the master's, one below it or one the user named; keep and per task; reading handover files and open questions; at most two rounds of review; the user's git rules, asked in a box; every question in a box; long-lasting work belongs in master session; the closing answer. The brief's form is exact:

```
Task: <what to do, in the user's words where they matter>
Folder: <the one repository or folder to work in>
Read first: <earlier handover files, or none>
Done when: <what done looks like>
Rules from the user: <what they said about git, connectors or style, or none>
Handover file: docs/master-agent/<yyyy-mm-dd>-<topic>/<nn>-<type>.md
```

- [ ] **Step 5:** Write the eight agent files. Frontmatter: `name`, `description` (when the master uses it), `model` (Global Constraints), `disallowedTools: Agent, Workflow, AskUserQuestion`. Each says its one job and its limits, then the same closing part: read the folder's `CLAUDE.md`; stay in the task; no password, key or token in a file; change something in a connector only when the brief passes on the user's yes; an open question goes in the file; write the handover file last, with `## Asked`, `## Done or found`, `## Proof`, `## Open questions`, `## Next`; answer in one or two lines with its path. The git agent's also says: follow the user's git rules; without any, commit or push only what the brief says the user asked for, and leave `docs/master-agent/` out; give a long message as several `-m`; a conflict in code goes back to the master, for an implementer.
- [ ] **Step 6: A test over these files:** all eight exist with the right model and `disallowedTools`; each has the five headings; the skill's brief passes `briefVerdict` once its placeholders are filled.
- [ ] **Step 7:** Run the checks: pass, `tests/unchanged.test.ts` and `tests/register*.test.ts` untouched. Commit: `Add the master agent command, skill and agents`.

### Task 7: Circles, details and `/subs`

**Files:** Modify `types/index.d.ts`, `hooks/crew.ts`, `hooks/publish.ts`, `hooks/watch.ts`, `hooks/pane.tsx`, `hooks/summary.ts`, `hooks/register.tsx`. Create `tests/crew-pane.test.tsx`.

**Produces:**

```ts
// types: LiveStatus gains `report?: string` (an agent's latest handover file); Group gains `crew?: AgentMode | 'ask'`
// hooks/publish.ts
export function ownStatus($: EngineInterface, now: number): Promise<LiveStatus>     // what it would write, in a group or not
// hooks/crew.ts
export function memberStatus(member: Member, info: AgentInfo | undefined, work: AgentWork | undefined, ownKey: string, now: number): LiveStatus
export function withCrew(group: Omit<Group, 'dots'>, crew: { mode: CrewMode; own: LiveStatus; members: LiveStatus[] } | null): Omit<Group, 'dots'>
export async function crewNow($: EngineInterface, now: number): Promise<{ mode: CrewMode; own: LiveStatus; members: LiveStatus[] } | null>
```

`readGroup` and `watchGroup` ask `crewNow` and pass the group through `withCrew` before the dots are made. With `null`, `withCrew` answers the same object.

- [ ] **Step 1: Failing tests for the group.**
  - `memberStatus`: title `implementer: refunds`; `appId` `agent_<id>`, so it never has an Open session button; working, idle and failed (`Stopped on an error`); steps and files from `agentWork`; context from `info`, else from the member; `report` set; a `sent` message to `ownKey` once it has reported.
  - `withCrew`: this session in the middle with the role `master`, its agents around it, and its sub-sessions if it is a master. In a sub-session its own master is one more circle and the other sub-sessions are left out. At most 12 around: working and waiting ones first, then the latest.
  - A gone member shows for 60 s after its end, then not. A kept one stays.
  - A dot goes out with a brief and with more work, and comes back with a report.
- [ ] **Step 2: Failing tests for the pane** on `desktop`: it opens when the mode is turned on, titled `Master agent`, also in a session outside any group, but never in a terminal. Heading `Master agent: Keep them` or `Master agent: Per task`; the line under the diagram says `Click a circle to see its details.` The details of an agent show `Latest handover file` with its path in place of `Subagents`. After `off` the pane shows what it does today.
- [ ] **Step 3: Failing tests for `/subs`**, also on `terminal`: `2 agents: 1 working, 1 idle`; with sub-sessions `2 agents, 1 session: …`; none yet → `No agents yet.`; `/subs refunds` shows that agent with a `Handover file:` line; `/subs off` and `on` answer as today.
- [ ] **Step 4:** Run: FAIL. Implement. **Step 5:** Run the checks: pass, `tests/unchanged.test.ts` untouched. Commit: `Show master agent's agents in the diagram and in /subs`.

### Task 8: README and the real session

**Files:** Modify `README.md`, `.claude-plugin/plugin.json` (the description only).

- [ ] **Step 1:** Add the section "Master agent" to the README: when to use which mode, the commands, the table of types with their limits and models, the handover folder, how a request goes, and every point of the spec's "Limits to tell the user". Name `~/.claude/master-agents.txt`. Say in the description that there are two modes. The version stays: the user decides it at release.
- [ ] **Step 2:** Run the checks. Commit: `Describe master agent in the README`.
- [ ] **Step 3: With the user**, in a session that loads this branch, on a throwaway repository. Ask before touching the installed plugin.
  1. Turn it on, pick "Per task", ask for a small fix: implementer only, its file, the circle leaves after a minute.
  2. `/agent-mode keep`, then a bug that needs an explorer, an implementer, a tester and a reviewer; then more work for the same implementer.
  3. Ask the master to read a code file and to run a build: both are refused and handed out.
  4. A commit: the user's own rule to ask first is followed, in a box.
  5. `/subs` on the phone and in a terminal (Claude Code 2.1.333 or later).
  6. `off`, then a master session with one sub-session: as before.
- [ ] **Step 4:** Fix what this finds, each with a test. Then hand over to superpowers:finishing-a-development-branch. The release notes name two things: master session no longer brings git rules, and Claude Code 2.1.333 is the oldest version that works.
