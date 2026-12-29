# Master agent: what the trial showed

Claude Code 2.1.358, 2026-12-29, a throwaway mod with two Haiku agents, in real `claude -p` sessions
(permission modes `acceptEdits` and `auto`). The box was tried in the desktop app.

## Chosen ways

- **Hold an agent:** `classic.SubagentStop` answers `{ ...(await next(e)), block: '<what is missing>' }`.
- **Its end:** `agent.report`, for a finished and for a stopped agent alike.
- **More work:** `SendMessage` to its id. The plugin refuses at `tool.call`; the engine also raises `agent.spawn` with `resume`.
- **Hide the types:** `agent.offer` answers `{ isOffered: false }`.
- **The box:** pending, see 3.

## 1. Holding an agent

- `block` makes it go on: it wrote the file and then ended. `stop_hook_active` is false the first time, then true.
- In auto mode an agent ends through the `SubagentHandback` tool. That raises `SubagentStop` as well, so one hook covers both. After the
  last reminder `SubagentStop` can come once more, for the hand-back itself: count the reminders given, not the stops.
- Stops, reports and turns come in this order: `SubagentStop` (each try), `turn.complete` and `agent.report`, in either order.
- An agent stopped with `TaskStop` raises no `SubagentStop`: only `turn.complete` (`aborted`) and `agent.report` (`stopped`, empty text).
- `agent.report` may add to the text and the master reads it, also when the text was empty.
- **An agent that wasn't told about the file doesn't trust the reminder**: in auto mode it took it for a request that isn't the user's and
  refused. So the brief names the file, and each agent's own instructions say that the plugin reminds it and that the reminder is part of
  the task.

## 2. More work for a finished agent

- `SendMessage` to its id wakes it with its memory. It raises `tool.call`, `SubagentStart`, `turn.start` (the text begins with "The coordinator
  sent a message while you were working:"), `agent.spawn` with `resume: { agentId }` and `background: true`, and later a new
  `SubagentStop` and `agent.report`. The id stays the same.

## 4. Hidden types

- Not offered: the model answers that there are none. Once `agent.offer` answers true, the model sees them at its next turn, in the same
  conversation. The event comes at every turn, and once more when an agent is started.

## 5. Who calls

- `tool.call`'s `agentId`, `SubagentStart`'s and `SubagentStop`'s `agent_id`, `agent.report`'s `agentId`, and `$.agent.list()`'s `id` are the id
  `agent.spawn` answered.
- **`SubagentStart` and the agent's `turn.start` come before `agent.spawn`'s `next` has answered**, so its first tool call can come before the
  plugin has noted it. `$.agent.list()` already has it then, with its type.
- A changed prompt reaches the agent, and `background: true` holds.
- `disallowedTools` in the agent's file holds: it had no `Agent`, `Workflow` or `AskUserQuestion`.
- `$.agent.list()`: `tokenCount` is how full its memory is, `contextWindowSize` its size (Haiku here: 1,000,000). While `agent.report` runs, the
  agent is still `running` there; afterwards `completed`, or `killed` when it was stopped.

## 6. /clear

- A running agent goes on, stays in `$.agent.list()` with its id, and reports into the new conversation.

## 3. The box

Pending: needs a click in the desktop app.

## 7. The finished version in real sessions

Four `claude -p` sessions on a throwaway project, master on Sonnet, permission modes `acceptEdits` and `auto`.

- No agent starts before the choice is made; where no box can be shown, the refusal names `/agent-mode`.
- An implementer fixed a bug and wrote its file. More work went to the same agent. `/subs` listed it.
- The master was refused code. The git agent made exactly the commit that was asked for, on a new branch.
- The mode, the master's note and the choice were there right after a `/clear`. `off` stayed off after another one.
- An agent doesn't get the master's note.
- In `acceptEdits` a test command still needs the user's approval, as in any session. The agent said so and claimed no result.
- **The engine empties `$.state` at a `/clear`**, between `session.end` and `SessionStart`: an agent at work lost its handover file.
  Its entry is now also kept in the module, which goes on through a `/clear`. Repeated: the agent wrote its file.

Not seen yet: the box, the pane and `/subs` in the desktop app and on the phone, a real terminal, macOS.
