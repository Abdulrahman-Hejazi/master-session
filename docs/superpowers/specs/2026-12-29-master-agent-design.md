# Master agent: design

Status: APPROVED 2026-12-29
Date: 2026-12-29
Branch: `master-agent`

## Why

Master session hands work to separate sub-sessions, one per service. That suits long-lasting work.
Master agent is the same idea for work that should finish in one place: one master that plans and
hands out, and **specialized agents** inside the same session that do the work.

## Goals

- A second mode with its own command. The master plans, hands out work and talks to the user.
- Eight types of agents, each kept to its own job by the plugin, not only by its instructions.
- Every agent hands over its work in a Markdown file.
- The user chooses at the start whether agents stay or do one task each.
- Every question to the user is a box to click.

## Not goals

- Any change to master session but its git rules. See "Master session stays as it is".
- Work that must outlive the session. That belongs in a sub-session.
- User-defined agent types. Eight fixed types first.
- A pane in the terminal. `/subs` answers there as text.
- A sandbox. Like today's guard, it stops the usual ways and not every trick.

## What would make this a failure

- Master session behaves differently, other than its git rules, for someone who doesn't use master agent.
- The master edits, reads, analyses, builds or runs code.
- An agent does another type's job, such as a reviewer changing code.
- An agent ends and nobody can tell what it did.
- Git work goes against the rules the user has set.

## The command

- `/master-session:master-agent` turns the mode on in this session. `off` after it turns it off.
- Only the user turns it on or off, or changes how agents work. The model can't.
- A session is in one mode at a time: turning on either mode replaces the other.
- It works in the desktop app and in a terminal.
- Like master session, it stays on through a `/clear` and lapses after 30 days without use.

**First thing after turning it on**, one box, asked again each time the mode is turned on:

> **How should agents work in this session?**
> ○ Keep them: each agent stays and remembers its work until the session ends
> ○ Per task: each agent does one task, writes its file and is gone

The choice covers all agents, with one exception: the reviewer always starts fresh, because one that
remembers the work misses its problems. No agent starts before the choice is made. The choice stays
through a `/clear`; the agents themselves don't, so the master starts new ones from the files.

**Changing it later:** `/agent-mode`, for the user alone, at any time.

- `/agent-mode keep` and `/agent-mode task` switch at once and say what changed.
- `/agent-mode` alone says which one is on and asks the same box again.
- **From keep to per task:** agents that wait are let go. One that is working finishes its task, writes its
  file and is then gone.
- **From per task to keep:** agents working now, and new ones, stay. Those already gone don't come back.
- In a session that isn't in this mode it says so, and how to turn the mode on.

## Master session stays as it is

One exception, which the user asked for: its git rules become the user's too. See "Git rules are the user's".

- Its command, guard rules, notes to the model, list of masters and `/subs` answers don't change, nor does its
  skill apart from the git rules.
- Master agent gets its own skill, its own guard rules in a file of their own, and its own list of sessions.
  Master session's list, `~/.claude/master-sessions.txt`, keeps its format, and only turning a mode on
  removes a session from the other mode's list.
- The new guard, agent types and circles work only in a session in the master agent mode. In every other
  session, agents show where they do today: in the details.
- Shared parts, such as the pane and `/subs`, are only added to. The existing tests stay as they are and
  must pass; a change that needs one of them edited goes back to the user first.
- New tests hold that a master session, its sub-sessions and a session in neither mode get the same guard
  answers, diagram, `/subs` text and notes as before.

## The master

It decides who does what and in which order, keeps the plan, reads the agents' files and answers the
user. It implements and analyses nothing.

| The master may | The master may not |
| --- | --- |
| Read, search, write and edit `.md` files | Open, search or change any other file, listing them included |
| Start its eight types of agents, message them and stop them | Start any other type of agent, or a workflow |
| Ask the user, in a box; report to its own master, in a sub-session | Start a sub-session or give one work; run any shell command: no build, compile, test, git or script |
| Use tools that touch no code, such as a ticket or a chat connector | Use a connector to a code host, such as GitHub or GitLab |

This is stricter than master session, which may also read `.txt`, PDFs and images, and use the shell.
A refused call says which type of agent to give the work to.

The project's own docs are the docs writer's job, although the guard lets the master edit any `.md` but the
agents' handover files.

**Sub-sessions.** In this mode the master starts none and hands none work, since the limits below don't
reach them. When work looks long-lasting it says so, and that master session fits better. Sub-sessions it
started before stay in the diagram. A sub-session may turn this mode on for its own service: it is then in
the middle of its diagram, with its own master as one more circle, and still reports to that master.

## The agents

| Type | Job | May change | Shell | Model |
| --- | --- | --- | --- | --- |
| Explorer | finds where things are in the code | nothing | only what looks | Haiku |
| Analyst | works out what it means: causes, impact, options | nothing | only what looks | Opus |
| Planner | writes the detailed steps for large work | nothing | only what looks | Opus |
| Implementer | writes code, fixes bugs, builds | any project file | all but git that changes something | Opus |
| Tester | writes and runs tests | test files | all but git that changes something | Opus |
| Reviewer | checks finished work with fresh eyes | nothing | only what looks | Opus |
| Docs writer | READMEs, guides, release notes | `.md` and `.txt` files | only what looks | Sonnet |
| Git agent | branches, commits, pushes, pull requests | nothing with the edit tools | `git`, `gh`, `glab` and what looks | Sonnet |

- **Each agent edits only its own handover files.** That holds for the implementer and the docs writer too,
  whatever else they may change, and for the master: it edits `00-plan.md` and only reads the others.
- "Only what looks", also in a pipe, but with no output to a file and no option that writes, deletes or runs
  something:
  - git: `status`, `log`, `diff`, `show`, `blame`, `ls-files`, `rev-parse`, `grep`, `describe`, `merge-base`,
    `ls-tree`, `cat-file`, `check-ignore` and `branch --show-current`
  - `cd`, `echo`, `grep`, `rg`, `find`, `ls`, `cat`, `head`, `tail`, `wc`, `cut`, `sort`, `uniq`, `pwd`, `sed -n`
    with the lines to print, and `xargs` with `echo`, `grep`, `ls`, `cat`, `head`, `tail`, `wc` or `cut`
  - in PowerShell also `Get-Content`, `Get-ChildItem`, `Get-Location`, `Select-String`, `Select-Object`,
    `Sort-Object`, `Measure-Object`, `Out-String`, `Write-Output` and `Test-Path`

  On macOS and Linux, Claude Code has no search tools of its own beside the shell.
- **Where they work:** each brief names one repository or folder, which must be the folder the master was
  started in, one below it, or one the user named. The agent reads that repository's `CLAUDE.md`. Claude
  Code's own permission questions still apply to other folders; the plugin adds no second check there.
- **Connectors:** only the git agent may use one to a code host, under the user's git rules. Other
  connectors, such as a browser or a design tool, are open to all agents for looking. Changing something in
  one, such as a ticket or a chat message, needs the user's yes, which the brief passes on.
- Agents start no agents of their own and never ask the user: an open question goes in their file.
- They follow the user's and the project's `CLAUDE.md`, as any agent does.
- A merge conflict in code goes to an implementer, not to the git agent.
- Two agents never work on the same files at the same time. Work on separate parts may run side by side.
- The user can ask for another model for a task.
- The eight types are offered only in a session in this mode, so other sessions don't see them.

**Two planners.** The master decides who does what. The planner agent works out the steps of large work,
because that takes reading code. The master turns its file into the plan the user approves.

**Keep them.** Related follow-up work goes to the agent that knows that part. An agent waiting for work
uses no tokens. When its memory is about 70% full it is not given more: a new one starts from its files.
**Per task.** A finished agent can't be woken again: the plugin refuses it. The next task gets a new one.

## Handover files

One folder per request, in the folder the master was started in:

```
docs/master-agent/2026-12-29-refund-bug/
  00-plan.md
  01-explorer.md
  02-analyst.md
  03-implementer.md
  04-tester.md
```

- `00-plan.md` is the master's: the request in the user's words, who does what, the status of each part,
  and what the user decided. First line: `Status: DRAFT`, `APPROVED <date>`, `DONE` or `ABANDONED`.
- Each task gets the next number, also when the same agent does it.
- The master names the file in each brief. A brief without one is refused.
- An agent can't finish before its file is there. If it still doesn't write it after two reminders, or
  crashes, it ends and the master tells the user what is missing.
- Each file has the same parts: **Asked**, **Done or found**, **Proof** (such as test results),
  **Open questions**, **Next**. The answer in the chat is one or two lines and the file's path.
- An agent reads the earlier files the master names, so nothing is retold.
- No passwords, keys or tokens in any file.

## How a request goes

**The order of agents isn't fixed.** The master and the user decide it for each task: which types take part,
in which order, which run side by side, and which repeat. For example:

| Task | A fitting order |
| --- | --- |
| A typo | implementer |
| A bug nobody understands | explorer → analyst → implementer → tester → reviewer |
| Tests first | tester → implementer → tester → reviewer |
| "Is this safe to change?" | explorer → analyst |
| Only new docs | docs writer → reviewer |

- The master picks the order that fits the task and writes it in `00-plan.md`, with a reason in a line.
- **Large work** (several services, more than a handful of files, or an open choice of approach): the user
  gets the plan with its order in a box, to approve or change, before any code is changed. Explorer,
  analyst or planner may run before that, to make the plan.
- **Small work** starts at once, and the master says the order in one line.
- The user's order wins. They can give it with the request ("tests first", "skip the reviewer") or change
  it while agents work. The master may say once what a change risks, and then follows it.
- The master may change the order when a handover file calls for it, and notes why in the plan. On approved
  large work it asks first when that adds or drops a type.
- Problems a reviewer finds go back to an implementer, at most twice; after that the user decides.

Two things hold in any order:

- **The user's git rules.** See the next section.
- **The end.** The master answers in a few lines, with a link to the folder.

## Git rules are the user's

The plugin brings no git rules of its own: when to ask, what may be pushed, how branches and commit
messages look, and whether handover files are committed are for the user to decide.

- They write them where Claude Code already looks: their own `CLAUDE.md` for every project, or a
  project's `CLAUDE.md` for that one. What they say in the session counts too, and wins.
- The master and the git agent follow those rules. When a rule says to ask first, the master asks in a
  box, since agents can't, and passes the answer on in the brief.
- **With no rules**, the git agent does what Claude Code does by default: it commits or pushes only when the
  user asked for that, and leaves the handover files out. Claude Code's own permission questions apply.
- The plugin doesn't check the rules: following them rests on the instructions. It only keeps git work with
  the git agent, as part of each type's job.
- The README shows an example of such rules to copy.

**The same in master session.** Its skill brings git rules today (section 2, and the briefs in section 5):
follow the repository's branch policy, keep `docs/` out of git, no push or merge without the user's OK, and
have a sub-session confirm that `docs/` is git-ignored. These go.

- A sub-session follows the user's own rules, which it reads from the same `CLAUDE.md` files. A brief passes on
  what the user said about git in the master, and adds no rule of its own.
- When a rule says to ask first, the sub-session asks the user itself, as it can today.
- With no rules it does what Claude Code does by default, as above, and leaves the master's `docs/` files out.
- The master itself still runs no `git` and only looks with `gh` and `glab`. That is its job, not a git rule,
  and the guard for it doesn't change.
- This is a change to the text of the skill alone, in a commit of its own, and the release notes name it:
  someone who relied on "no push or merge without the user's OK" now has to write that rule down.

## Questions

Every question in this mode is a box to click, the master's own included. Several answers can be ticked
where more than one can apply; where they rule each other out, one is picked. A question never stands as
plain text at the end of an answer. The user can always type something else in the box.

It asks: how agents work (at the start, and at `/agent-mode`), to approve a plan and its order for
large work, when the user's own rules say to ask, and for an open question only the user can answer.

## Pane and `/subs`

- In the desktop app the diagram shows the master in the middle and its agents around it, named by type
  and task, such as `implementer: refunds`. States, steps, dots and the motion switch work as now. A dot
  goes out with each brief and comes back with each report.
- A kept agent stays as idle while it waits. A per-task agent leaves a minute after it finishes.
- A click shows the agent's tasks, files, context use and the path of its latest handover file. There is
  no Open session button, since an agent has no session.
- `/subs` lists the agents as it lists sessions, also in a terminal and on the phone. `/subs <name>` gives
  one agent's details. `/subs off` and `on` work as now.
- If the session has sub-sessions too, they show in the same diagram.

## Limits to tell the user

- Agents live in the session. Closing it stops running ones; files already written stay.
- The user talks to agents through the master.
- The guard's known gaps apply to implementers and testers, who have a shell: a shell command can write a
  file the edit tools would refuse.
- If the guard itself fails, it lets the call through rather than locking the session, as today.

## Approaches considered

- **A. Instructions only.** Smallest. Nothing stops an agent or the master from leaving its job. The user
  ruled this out: the master must not be able to edit, analyse or compile.
- **B. Instructions plus the guard.** **Picked.** More to build and test, on top of the guard and pane that
  exist.
- **C. A fixed route run by the plugin.** Most predictable, but the order must fit the task,
  a small fix would cost as much as a large one, and it is the most to build.

## Decided by the user

The same idea as master session, with agents; sub-sessions for long-lasting work; the types analyst,
planner, explorer, implementer, tester, reviewer, docs writer and git agent; the master is a planner that
implements and analyses nothing; agents hand over in Markdown files; keep or per task, chosen at the start,
and a command to change it later; the user and the master decide the order of agents for each task;
all questions in boxes; the master edits and checks only Markdown files and compiles nothing; each type of
agent edits only its own handover files; agents show as circles in the live diagram and `/subs` lists them;
git rules are left to the user, in master session too; apart from that, master session isn't affected;
the tester runs on Opus and the git agent on Sonnet.

## Calls made here, open to correction

- The master has no shell at all, not even commands that only look.
- The reviewer always starts fresh.
- The models of the other six types, the limits of each type, and the two rounds of review.
- The planner agent beside the planning master.
- The folder `docs/master-agent/`.
- The master uses only these eight types.
- What counts as large work.
- That a plan is approved before large work is up to the master, since the plugin can't tell large from small.
- What the git agent does when the user has set no git rules.
- No sub-sessions in this mode, and a sub-session may use it for its own service.
- Where agents work, and which connectors they may use.
- The name `/agent-mode` (`/agents` is Claude Code's own), and what a change does to agents at work.

## Left to the builder

File layout, the form of the mode's own list, how the plugin learns the answer to the first box, what counts as a test file in
the common languages, and exact wording. Check first, in a real session: that the plugin can keep an agent
from finishing without its file, that a finished agent can be given more work, that the
plugin can read a box's answer, and that the types stay hidden
in other sessions. If one of these can't be done, bring it back to the user. New behaviour
gets tests, and the README gets a section on the mode.
