# master-session

Run one **master** Claude Code session that plans and routes work, and one **sub-session** per
service that does it. This repository holds both halves:

- **The plugin**: a guard that keeps the master hands-off the code, a side pane showing what
  every session in the group is doing, and `/subs` to check the group as text, from the mobile
  app too.
- **The skill** (`skills/master-session/SKILL.md`, installed with the plugin): the master's
  rules: plan in `docs/*.md`, route each request to the session that owns the repo, ask when
  unsure.

Needs the Claude desktop app (its Code tab): routing uses the app's session tools, which a
terminal session doesn't have.

> **Tested on Windows only.** The guard's folder rules include macOS paths, but it hasn't been
> run on macOS or Linux yet. If something doesn't work for you, on any system, please
> [open an issue](https://github.com/Abdulrahman-Hejazi/master-session/issues) with what you
> ran and what happened.

## Install

**From the marketplace (recommended).** The plugin and the skill install together:

```
/plugin marketplace add Abdulrahman-Hejazi/master-session
/plugin install master-session@master-session
```

In the desktop app you can do the same from **+ → Plugins → Add marketplace**. The skill's
command is then `/master-session:master-session`.

**By hand.** Clone the repository, point Claude Code at it as a local marketplace, and install
from there (`/plugin marketplace add <path to the clone>`, then the same install line). If you
only want the skill's rules without the plugin, copy `skills/master-session/SKILL.md` to
`~/.claude/skills/master-session/SKILL.md`; its command is then `/master-session`. Without the
plugin there is no guard, pane or registration, so keep both if you can.

**Start.** In the session you want as the master, run the skill's command. Add `off` to hand the
role back (`/master-session:master-session off`).

## The guard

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
are never touched. In the master:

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

It opens by itself in a master and in each sub-session it started, and lists the group:

- a line on top with how many sessions are working, waiting for you, or quiet, how many messages
  are queued for them, and the group's steps done
- per session, most urgent first: its name and state (**Working**, **Waiting · 5m** once its turn
  ended, **Quiet · 2h**, **Done**), how many messages wait in its queue (**2 queued**: sent while it was
  busy, not yet taken in), a progress bar, every step of its task list marked done (✓),
  running (▸) or not started (○), what it finished in earlier task lists (earlier requests, and
  conversations before a `/clear`), the folders it works in, and the file it touched last
- the subagents of the session it is open in, when there are any

Groups are found from the app's own records in `~/.claude/projects`, read-only: a sub-session's
first prompt names its group's shared notes folder (or comes from the session that started
it), and a master is a registered session or one that started sessions, linked by those notes
folders or by the titles it started sessions with. Each desktop-app session is one row, however
often it was cleared: a `/clear` starts a new conversation, and the pane shows the current one
(a cleared master also stays registered). Sessions you archive in the desktop app,
and sessions quiet for more than 24 hours, drop off the pane and `/subs`.
In a session outside any group the pane lists sessions active in the last 30 minutes.

In a sub-session the plugin adds a short note to the system prompt asking the model to keep its
task list current, because that list is what the percentage measures.

## Commands

- `/subs` (or its longer name `/sub-sessions`): the group's summary as text, each session with
  its full task list and its latest finished steps from earlier task lists, so you can check
  the group from the mobile app over Remote Control, which shows no panes. It also reopens the
  pane, and answers while the session is busy. (Claude Code's own `/status` can't carry the
  summary: the desktop app handles `/status` itself, so a plugin never sees it.)
- `/master-session:master-session` (or `/master-session` for a hand-copied skill), with `off`
  to undo: register or unregister this session as the master and load its rules.

## What it reads, writes and changes

Everything stays on your computer. The plugin sends nothing over the network, runs no programs,
and calls no model.

**Reads** (read-only, every 30 seconds while a session is open):

- your Claude Code session transcripts in `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`), only
  ones that changed recently: the newest few megabytes for titles, task lists, files touched and
  queued messages, and the whole file, a few megabytes at a time, for which group it belongs to
- the desktop app's session records and its archive list, in
  `%LOCALAPPDATA%\Claude-Data\…\claude-code-sessions` on Windows or
  `~/Library/Application Support/Claude` on macOS, to group a session's conversations and skip
  archived ones
- the registry file, `~/.claude/master-sessions.txt`
- the subagents of the session it runs in, as Claude Code lists them, and the files and task
  lists their tool calls name (kept in the session's memory, not on disk)
- environment variables that locate those folders (`CLAUDE_CONFIG_DIR`, `USERPROFILE`, `HOME`,
  `LOCALAPPDATA`, `TEMP`, `TMP`, `TMPDIR`)
- in a master only: whether a path the Grep tool is about to search is a file or a folder

**Writes** one file: `~/.claude/master-sessions.txt`, the list of master sessions, changed only
when you register a session or hand the role back (and to renew an entry's date while it is in
use).

**Changes in a session:**

- in a registered master, it refuses tool calls the guard blocks (see [The guard](#the-guard));
  every other session's tool calls pass untouched
- it adds a short section to the system prompt: in a master, a reminder of the skill; in a
  sub-session, a note to keep its task list current
- it opens the pane and adds the `/subs` and `/sub-sessions` commands

It does not change your settings, permissions or other plugins.

## License

MIT
