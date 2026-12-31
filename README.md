# master-session

A **master** Claude Code session plans the work and hands it out, and keeps off the code. There are
two modes, and a session is in one at a time:

- **Master session**, for long-lasting work spread over services: the master routes each piece of
  work to a **sub-session**, one per service.
- [**Master agent**](#master-agent), for one piece of work done within one session: the master hands
  it to specialized agents.

This repository holds the plugin and a skill for each mode. For master session:

- **The plugin**: a guard that keeps the master hands-off the code, a side pane with a live
  diagram of what every session in the group is doing, and `/subs` to check the group as text,
  from the mobile app too.
- **The skill** (`skills/master-session/SKILL.md`, installed with the plugin): the master's
  rules: plan in `docs/<project>/<plan, feature or task>/`, route each request to the session that
  owns the repo, ask when unsure.

Master session needs the Claude desktop app (its Code tab): routing uses the app's session tools,
which a terminal session doesn't have. Master agent works in a terminal too.

> **Tested on Windows only.** The guard's folder rules include macOS paths, but it hasn't been
> run on macOS or Linux yet. If something doesn't work for you, on any system, please
> [open an issue](https://github.com/Abdulrahman-Hejazi/master-session/issues) with what you
> ran and what happened.

## Install

**Check your version first.** The plugin needs Claude Code 2.1.333 or later. An older version
refuses the whole plugin, the guard included. It has been tested on 2.1.358, on Windows.
`claude --version` in a terminal shows the version your terminal runs. The desktop app brings its
own Claude Code, so the two can have different versions.

**From the marketplace (recommended).** The plugin and the skill install together:

```
/plugin marketplace add Abdulrahman-Hejazi/master-session
/plugin install master-session@master-session
```

In the desktop app you can do the same from **+ → Plugins → Add marketplace**. The skill's
command is then `/master-session:master-session`.

**By hand.** Clone the repository, point Claude Code at it as a local marketplace, and install
from there (`/plugin marketplace add <path to the clone>`, then the same install line). If you
only want master session's rules without the plugin, copy `skills/master-session/SKILL.md` to
`~/.claude/skills/master-session/SKILL.md`; its command is then `/master-session`. Without the
plugin there is no guard, pane or registration, so keep both if you can. Master agent needs the
plugin.

**Start.** In the session you want as the master, run the skill's command. Add `off` to hand the
role back (`/master-session:master-session off`). For the other mode, see
[Master agent](#master-agent).

## Git rules

The plugin brings no git rules. A sub-session, or master agent's git agent, follows your own
`CLAUDE.md` (`~/.claude/CLAUDE.md`, for every project) or a project's `CLAUDE.md`, for that one.
Without any, Claude Code's defaults apply: it commits or pushes only when you ask.

To set rules, write them there. For example:

```markdown
# Git
- Ask me before every commit, push and merge.
- Follow the repository's branch policy.
- Keep the plans and notes in `docs/` out of git.
```

## The guard

This is master session's guard. Master agent has [limits of its own](#master-agent).

The guard is a guardrail, not a sandbox. It catches the ways a well-meaning model usually reaches
for code (an edit, a read, `git`, a `gh pr merge`) and sends it back to route the work instead.
A model set on getting around it can, so the skill's rules are what really keep the master off
the code.

Only a session registered as the master is checked (the skill's command, or the skill's own
`echo master-session-register`). The list lives in `~/.claude/master-sessions.txt`; an entry
lasts 30 days and renews while the session is in use. Only the user hands the role back, with
`/master-session:master-session off`. In the master, the model's own Skill call with `off` is
refused, and so are shell commands that mention the registry file, Claude's `settings.json`
files, the plugins folder, or `plugin disable`/`uninstall`. Sub-sessions and every other session
are not checked by it. In the master:

| Allowed | Blocked |
| --- | --- |
| Through Claude's edit tools: Markdown in `docs/` and the memory folder; `.md`/`.txt` in any folder named `side-session-notes`; any file in the temp `claude` folder (every session's scratchpad) | Every other edit or write through Claude's edit tools |
| Reading docs (`.md`, `.txt`, images, PDFs) anywhere, and anything in Claude's own folders | Reading source and config files |
| Searching docs, or inside `docs/` and Claude's own folders | Searching code, including a code file named outright with a doc-only glob |
| `glab` that looks: `mr` view, list, approvers; `ci` status, view, list, get, trace; `pipeline` status, view, list, get; `issue`, `repo`, `release` view, list; `label list`; `auth status` | `glab`/`gh` that act (merge, approve, comment, create, close, clone, push, upload, delete) and diffs |
| `gh` that looks: `pr` view, list, checks, status; `run` view, list, watch; `workflow`, `issue`, `repo`, `release` view, list; `issue status`; `search` prs, issues, repos; `label list`; `auth status`; `gh status` | |
| Help and version of either; GET `api` calls | `api` calls that write (`-f`/`-F`, `--input`, any method but GET), ask for a diff by header, or return code: contents, files, raw, diffs, changes, a single commit, compare, versions, code search, archives |
| Everything else in the shell | `git` and `graphify`, and the `gh`/`glab` rules above, also behind `bash -c`/`-lc`, `cmd /c`, `powershell -Command`, `eval`/`iex`, `npx`, `timeout`, `xargs`, a captured output (`$out = git log`), a `$var`/`${var}` or an alias defined in the same command; encoded PowerShell commands |

A blocked call comes back to the model with the reason and where the work belongs instead. The
guard fails open: if it hits an error it lets the call through rather than locking the session.

**Known gaps.** The guard reads tool calls, not intent. It does not stop:

- shell reads and writes of files: `cat Foo.java`, `Get-Content`, `sed -i`, `>`, `Set-Content`
- a script written to the scratchpad (any file type is writable there) and then run, or other
  interpreters: `python -c`, `node -e`, `Start-Process`
- tools named in ways the command parser can't follow: command substitution (`$(echo git)`),
  string building (`& ('gi'+'t')`), `find -exec git`, an alias or script from an earlier command
- Grep of a file without an extension (`Dockerfile`, `.env`) when the guard can't tell from the
  disk that the path is a file
- the Glob tool and `ls` (file names only)
- a version-control connector, `WebFetch` of raw files, or the browser
- Claude's own folders (`~/.claude`, the temp `claude` folder, the app's data folder), which are
  readable in full because sessions' records and notes live there
- a registry, settings or plugin change spelled without the plain words the guard looks for: a
  glob (`master-sess*`), a `cd` into the folder first, or extra flags in between
  (`claude plugin --scope user disable`)

Over-cautious blocks to know:

- `gh api graphql` is refused even for reads (its query is sent with `-f`)
- any shell command that mentions `settings.json` or `.claude/plugins` is refused, whichever
  project's
- GitHub's `git/commits/<sha>` (metadata only) and any `api` call with a header containing `raw`
  are refused

The registered master is also reminded of the skill in its system prompt on every turn, so the
skill applies there and nowhere else.

## The pane

It opens by itself in a master and in each sub-session it started, but never in a terminal (the
`claude` command): there `/subs` answers as text. In the desktop app it draws the
group as a live diagram, and a click on a session shows its details.

**The diagram.** The master is in the middle, and a line joins it to each session around it. Every
node has its name, its state in words and, when it has a task list, its steps done (`3/6`). A line
on top counts how many of them are working, waiting and idle.

| Session | Look | Meaning |
| --- | --- | --- |
| Master | filled blue, always highlighted | the session that coordinates; only its text says what it is doing |
| Working | bright green ring and glow, pulsing when Motion is on | a turn is running |
| Waiting | dimmer amber ring and glow | it needs you, and says why: `Needs your OK`, `Has a question`, `Stopped on an error`, or `2 steps left` when its turn ended with steps left on its task list |
| Idle | no highlight | nothing runs and it needs nothing from you: its turn ended with no steps left, or you stopped it |

A question written as plain text at the end of a turn, with no steps left, shows as idle. A
working session that shows no sign of life for 3 minutes, because it crashed for example, turns
idle too, and so does one that needs your OK or has a question after 10 minutes, for example when
the app was closed.

A dot gliding along a line for a second is a message from one session to another. The task a session
is started with counts as one, and so does its report when a turn ends. Several sent
together travel as one dot with their number on it. Between two sub-sessions a dashed line shows
for as long as the dot. The session that gets the message says `1 queued` while the message waits,
`Processing` while it works after taking it in, and `Took 14s` when that turn is over, unless it
needs you: that is said first.

In a sub-session the same diagram shows, with that session marked "this session". A sub-session
that started sessions of its own is in the middle of its own diagram, with its master around it,
marked "Master". While no master is found, or when it is archived or deleted,
the middle says `No master`.

**The details.** Click any session, the master included:

- its name, state and folder
- **Tasks**: every step of its task list marked done (✓), running (▸) or not started (○), and what
  it finished in earlier task lists (earlier requests, and conversations before a `/clear`)
- **Files**: the folders it works in, and the last 6 files or folders it read, changed or searched
- **Subagents**: each one's name, state and steps done
- **Context**: how full its context window is

**Back** returns to the diagram. **Open session** has the app show that session: one that this
session started is shown in the main pane, any other beside this one, and the app may ask you
first. If the app doesn't do it, the pane says so and names the session to pick in the sidebar.
The session you are in has no such button.

**Which sessions show.** Groups are found from the session transcripts and the desktop app's
records, read-only: a sub-session's first prompt names its group's shared notes folder (or comes
from the session that started it), and a master is a registered session or one that started
sessions, linked by those notes folders or by the titles it started sessions with. Each desktop-app
session is one node, however often it was cleared: a `/clear` starts a new conversation, and the
pane shows the current one (a cleared master also stays registered).

- Archived and deleted sessions don't show, the master included. Archiving, unarchiving, deleting
  or renaming a session shows within 30 seconds.
- Sub-sessions quiet for more than 24 hours drop off. The session you are in and its master stay,
  and so does an open session that needs your OK or has a question.
- At most 12 sessions show around the middle, the most recently active ones.
- A session still running an older version of the plugin shows too, from its transcript, which is
  read every 30 seconds. Its subagents and context are missing, and so is whether it needs your OK,
  has a question or stopped on an error.

**Motion.** The button at the top turns the pulse off and on, for every session. The dots stay.
When your system asks for less motion, that wins: no pulse and no dots, the line lights up instead,
and the button says `Motion: off (system setting)`.

**In VS Code** the pane is a list of the group's other
sessions: each with its state (**Working**, **Waiting · 5m** once its turn ended, **Done** if that
left every step done, **Quiet · 2h**), its queued messages, task list, earlier steps, folders and
latest file, then the subagents of the session it is open in. A session with no task list shows the
first line of its latest reply. The list is read from the transcripts, again every 30 seconds, so
it can't tell that a session needs your OK, has a question or stopped on an error. The mobile app
and a terminal show no panes: use `/subs` there.

In a session outside any group the pane doesn't open by itself. `/subs` opens it as a list of the
sessions active in the last 30 minutes, in the desktop app too.

**Cost.** A hidden or closed pane reads nothing. Each session in a group writes a small status file.
Twice a second a diagram on show checks those files, reads only the ones that changed, and draws
again only when something in it changed. The pulse runs for as long as a session works, so Motion
off is the lighter setting. What a session reads and writes with no pane in view is listed
[below](#what-it-reads-writes-and-changes).

**Turning it off.** `/subs off` closes the pane and keeps it from opening, in every session, until
`/subs on`. Both work from a terminal too, for the sessions elsewhere. The pane's own close
button closes it in that session only, and `/subs` opens it again.

In a sub-session the plugin adds a short note to the system prompt asking the model to keep its
task list current, because that list is what the steps done are counted from.

## Commands

`/subs` has a longer name, `/sub-sessions`, that takes the same words. It answers while the session
is busy, and from the mobile app over Remote Control. The answer is for you alone: it isn't added
to the model's context. (Claude Code's own `/status` can't carry it: the desktop app handles
`/status` itself, so a plugin never sees it.)

- `/subs`: the group in a few lines, the sessions that need you first. It also opens the pane,
  except in a terminal; if the pane is off it stays off, and the answer says so.

  ```
  6 sessions: 1 waiting, 2 working, 3 idle

  ! auth-service 3/5: needs your OK
  ▸ billing-api 2/4: Fix the rounding
  ▸ search 1/4: Compare three index designs

  Idle: web-app, infra, mobile-app
  ```

  In a sub-session, its master comes first, marked ★, and isn't counted. In a sub-session that
  started sessions of its own, the master is counted.
- `/subs <name>`: one session's details. Part of the name is enough; if several sessions match, it
  lists them. It opens no pane.

  ```
  ▸ billing-api: working · 1 queued
  Folder: C:/projects/billing-api

  Tasks: 2 of 4 done
  ✓ Read the spec
  ✓ Add the field
  ▸ Fix the rounding
  ○ Run the tests
  Done earlier: Set up the branch, Find the cause, Write a failing test, List the callers, Update the notes and 1 more

  Files: in src/invoices, test
  • edit src/invoices/total.ts
  • write test/total.test.ts

  Subagents:
  • Benchmark design B: working, 3/5

  Context: 59% full, 118k of 200k tokens
  ```
- `/subs off`: turns the pane off in every session. Panes open in other sessions close within
  seconds, or when they are next shown. No session writes a status file while it is off, and
  `/subs` reads the transcripts instead. It then can't tell that a session needs your OK, has a
  question or stopped on an error: such a session shows as working or idle. Subagents and context
  are missing too. It answers:

  ```
  The pane is off in every session. Turn it back on with /subs on.
  ```
- `/subs on`: turns it back on, and opens it in this session. Panes it closed in other sessions
  don't come back by themselves: `/subs` there opens them again. A session that needs your OK or
  has a question shows it again within a minute. One that stopped on an error shows as idle until
  something happens in it. It answers:

  ```
  The pane is on.
  ```
- `/master-session:master-session` (or `/master-session` for a hand-copied skill), with `off`
  to undo: register or unregister this session as the master and load its rules.
- Master agent has two commands of its own, [below](#master-agent).

## Master agent

One session, one piece of work. The master plans, hands out the work and answers you. Eight types of
agents inside the same session do the work, and each hands it over in a Markdown file. For work that
should outlive the session, use master session.

### Commands

- `/master-session:master-agent` turns the mode on in this session, in place of master session if
  that was on. With `off` it turns the mode off: agents still at work finish their task, within
  their limits. Like master session it stays on through a `/clear` and lapses after 30 days without
  use.
- `/agent-mode keep` or `/agent-mode task` changes how agents work. `/agent-mode` alone asks you
  again.

Only you turn the mode on or off, or change how agents work.

Each time you turn it on, a box asks how agents should work:

- **Keep them**: each agent stays and remembers its work until the session ends. Related work goes
  back to it, until its memory is 70% full.
- **Per task**: each agent does one task, writes its file and is gone.

The reviewer always starts fresh. No agent starts before you choose. If you close the box, it comes
again when the next agent is about to start. Switching to per task lets waiting agents go; agents at
work finish first.

### The agents

| Type | What it's for | What it may change | Model |
| --- | --- | --- | --- |
| `explorer` | finds where things are in the code | nothing | Haiku |
| `analyst` | causes, impact and options | nothing | Opus |
| `planner` | the detailed steps of large work | nothing | Opus |
| `implementer` | writes code, fixes bugs, builds | any project file | Opus |
| `tester` | writes and runs tests | test files | Opus |
| `reviewer` | checks finished work | nothing | Opus |
| `docs-writer` | READMEs, guides, release notes | `.md` and `.txt` files | Sonnet |
| `git-agent` | branches, commits, pushes, pull requests | git | Sonnet |

- Every agent also writes its own handover file, and no other agent's.
- In the shell, the agents that only look (`explorer`, `analyst`, `planner`, `reviewer` and
  `docs-writer`) may run what looks, also in a pipe, but with no output to a file and no option that
  writes, deletes or runs something:
  - git: `status`, `log`, `diff`, `show`, `blame`, `ls-files`, `rev-parse`, `grep`, `describe`,
    `merge-base`, `ls-tree`, `cat-file`, `check-ignore` and `branch --show-current`
  - `cd`, `echo`, `grep`, `rg`, `find`, `ls`, `cat`, `head`, `tail`, `wc`, `cut`, `sort`, `uniq`, `pwd`,
    `sed -n` with the lines to print, and `xargs` with `echo`, `grep`, `ls`, `cat`, `head`, `tail`,
    `wc` or `cut`
  - in PowerShell also `Get-Content`, `Get-ChildItem`, `Get-Location`, `Select-String`,
    `Select-Object`, `Sort-Object`, `Measure-Object`, `Out-String`, `Write-Output` and `Test-Path`
- `git-agent` may run the same programs beside `git`, `gh` and `glab`.
- `implementer` and `tester` may run anything but git changes.
- Changing git, a pull request or anything on a code host is for the git agent alone, and so is a
  connector to a code host such as GitHub or GitLab.
- In other connectors, such as a ticket tool, agents may look. They are told to change something
  there only after your yes.
- The master reads, searches and edits only `.md` files and runs no command. It starts no other type
  of agent and no sub-session.

The types are offered only in a session in this mode.

### Handover files

Each request gets a folder, in the folder you started the master in:

```
docs/master-agent/2026-12-29-refund-bug/
  00-plan.md          the master's: your request, the order, the status, what you decided
  01-explorer.md      one file for each task
  02-implementer.md
```

A file says what was asked, what was done or found, the proof, open questions and what comes next. A
brief without a handover file is refused. An agent that ends without its file is reminded twice;
after that it may end, and the master is told the file is missing.

### How a request goes

1. The master writes the plan and picks which types take part, and in what order. A typo needs only
   an implementer; an unclear bug may need five types.
2. Small work starts at once. For large work (several services, many files or an open choice) you
   approve the plan in a box before any code changes.
3. Agents work, side by side where their files don't overlap. What a reviewer finds goes back at
   most twice; after that you decide.
4. The master answers in a few lines, with the folder.

Your order wins: say "tests first" or "skip the reviewer" at any time. Questions to you come as
boxes to click. Your [git rules](#git-rules) hold here too.

### Seeing the agents

In the desktop app the pane opens with the master in the middle and its agents around it. Each
circle shows the agent's type, and the task below it. A dot goes out with each brief and comes back
with each report. A click shows the agent's task list, files, context use and latest handover file;
there is no **Open session**, as an agent has no session. An agent that gets no more work leaves a
minute after it finishes.

`/subs` lists the agents, in a terminal and on your phone too, as `implementer: refunds`.
`/subs refunds` gives one agent's details. `/subs off` and `on` work as above.

A sub-session may turn master agent on for its own service. Its master is then one more circle, and
it still reports to it.

### Limits

- Agents live in the session. Closing it stops the running ones; files already written stay.
- You talk to agents through the master.
- The guard is a guardrail, not a sandbox. `implementer` and `tester` have a shell, so a shell
  command can write a file the edit tools would refuse. The git agent's git can run programs too,
  through hooks or `rebase --exec`.
- If the guard itself fails, it lets the call through rather than locking the session.
- Approving large work and following your git rules rest on the agents' instructions; the plugin
  doesn't check them.

The plugin keeps the list of master agent sessions in `~/.claude/master-agents.txt`.

## What it reads, writes and changes

The plugin itself sends nothing over the network, runs no programs, and calls no model. What it
writes stays on your computer. When you use `/subs` from the mobile app, Claude Code's Remote
Control carries the answer to your phone: session names and states, steps, folders and file paths,
the names and states of subagents, and how full the context is.

It calls one tool, the desktop app's own `open_session_in`, and only when you press **Open
session**: it passes the session's id and whether to show it in the main pane or beside this one.
To the app that is the same as you opening the session, so a turn that was cut off there may
resume.

**Reads** (read-only):

- your Claude Code session transcripts in `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`): of those
  that changed in the last 24 hours, the newest few megabytes for titles, folders, task lists, files
  touched, queued messages and the latest reply (the list shows its first line when a session has
  no task list; `/subs` and the status files never have it), and for this session and those that
  could be its master the whole file, a few megabytes at a time, for which group it belongs to. Of
  older ones, the start, for who started a session, and more only for this session or its master
- the desktop app's session records and its archive list, in
  `%LOCALAPPDATA%\Claude-Data\…\claude-code-sessions` on Windows or
  `~/Library/Application Support/Claude` on macOS, to group a session's conversations, name them
  and skip archived and deleted ones
- the status files described below, and the plugin's own settings
- the registry file, `~/.claude/master-sessions.txt`, and master agent's list,
  `~/.claude/master-agents.txt`
- in master agent: whether a brief's folder and handover file exist, what a handover file holds, to
  see that it was written, and the list of the session's agents
- what happens in the session it runs in, as Claude Code reports it: turns starting and ending,
  waiting for you, how full the context is, its subagents, the files and task lists that tool calls
  name, and messages to and from other sessions. The text of prompts and messages is looked at, as
  they come in, only for whether another session sent it, which one, and how many messages it
  holds. That text is not kept
- for the guard: each shell command, to see whether it is the register command, and every tool call
  in a registered master, or in master agent and by its agents, to check it against the rules. These
  checks keep nothing
- environment variables that locate those folders (`CLAUDE_CONFIG_DIR`, `USERPROFILE`, `HOME`,
  `LOCALAPPDATA`, `TEMP`, `TMP`, `TMPDIR`)
- in a master only: whether a path the Grep tool is about to search is a file or a folder

**When it reads:**

- while the diagram or the details are shown: the status files twice a second, only the changed
  ones; the transcripts and the app's records every 30 seconds
- while the list is shown: the transcripts and the app's records every 30 seconds
- each time you run `/subs`, except `/subs off`
- the plugin's settings: at most every 5 seconds while a pane is shown, on `/subs`, when a session
  checks its group, and each time a session in a group considers writing its status file (at most
  once a second), with the pane off too
- when a session starts: the status folder, for the clean-up described below
- in every session, to find out whether it is in a group: the transcripts and the app's records
  when it starts, in its first turns, after a `/clear` or a resume, and when it registers or starts
  another session. A sub-session whose master isn't found yet looks again every 30 seconds,
  except while the pane is off
- in every session, for the guard: the registry file and master agent's list on each tool call and
  each time the system prompt is put together. If either list has an entry and the app doesn't list
  this conversation, the app's records too, at most every 30 seconds

**Writes:**

- **The registry**, `~/.claude/master-sessions.txt`: the list of master sessions, changed only when
  you register a session or hand the role back (and to renew an entry's date while it is in use).
- **Master agent's list**, `~/.claude/master-agents.txt`: the sessions in that mode and how their
  agents work, changed when you turn the mode on or off or choose, and after a `/clear` in that mode
  (and to renew an entry's date).
- **Status files**, in `~/.claude/master-session-live/` (or under `CLAUDE_CONFIG_DIR`): one for
  each master and sub-session, for the panes and `/subs` of the group to read. A session outside
  any group writes none.
  - It holds the session's ids, name and folder; its role, its groups, which group it was started
    into and the names of the sessions it started; its state and why it waits; the text of its task
    list's steps and of up to 15 finished earlier; the paths of the last 6 files or folders it
    touched (in full when outside its folder), with what it did (read, edit, write, search) and
    when; the name, state and step count of its subagents; how full its context is; how long its
    last turn took, if that turn took in a message; when it was written; and, for each message
    sent or received in the last 5 minutes or still queued, the other session's id and the times.
    **So names of steps, file paths and folders are in it.**
  - It never holds the text of a message, a prompt or a reply, the contents of a file, or what a
    search looked for.
  - It is written when something in it changes, at most once a second, and once a minute while the
    session works, needs your OK or has a question. With the pane off nothing is written.
  - It is removed when its session leaves the group, for example when you resume another
    conversation in it. Closing, archiving or deleting a session, or `/subs off`, leaves the file.
    Each session that starts deletes the ones untouched for 24 hours: only files in that folder that
    have this plugin's format and are named after the session in them. Anything else there stays.
- **Two settings**, Motion and the pane on or off, with the time the pane was last turned on, in
  the storage Claude Code keeps for the plugin. All sessions on the computer share them.

**Changes in a session:**

- in a registered master, it refuses tool calls the guard blocks (see [The guard](#the-guard)); in
  master agent, what the master and each agent may not do (see [Master agent](#master-agent)); every
  other session's tool calls pass untouched
- in master agent, it asks you how agents work, starts them in the background with full paths in
  their briefs, and holds one back from ending until its handover file is written
- it adds a short section to the system prompt: in a master of either mode, a reminder of the
  skill; in a sub-session, a note to keep its task list current
- in master agent, it adds a line to the conversation when you choose or change how agents work, after
  a `/clear` or a compaction, and when the mode ends
- it opens the pane in a master of either mode and in a sub-session, unless the pane is off, and
  closes it when you turn it off
- it adds the `/subs`, `/sub-sessions` and `/agent-mode` commands

It does not change your Claude Code settings, permissions or other plugins.

## License

MIT
