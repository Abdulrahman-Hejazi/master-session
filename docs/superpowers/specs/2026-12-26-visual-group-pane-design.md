# Visual group pane: design

Status: APPROVED 2026-12-26
Date: 2026-12-26
Look and movement reference: `<work>\pane-demo\index.html`, version B (throwaway, not product code)

## Why

Someone running a master session and several sub-sessions wants to see at a glance who is working,
who needs them, and who is talking to whom. Today's pane is a long text list, refreshed every 30
seconds, with every task list always expanded.

## Goals

- First layer: a live diagram of the group.
- Second layer: one session's details, with a button that opens that session.
- Near-real-time: a change shows within about a second.
- Low resource use, and no model calls at all.

## Not goals

- Changing the guard or the master's skill.
- Controlling sessions from the pane (messaging, stopping, approving).
- Any pane in the terminal (decided by the user on 2026-12-29): it never opens there, by itself or by
  `/subs`, which answers as text. VS Code keeps today's list.
- A diagram on mobile, which shows no panes. `/subs` stays the way to check from there.

## What would make this a failure

- It noticeably slows the computer while a group works.
- It shows a state that is wrong, above all "working" for a session that needs the user.

## First layer: the diagram

- The master is a larger, highlighted node in the middle. Each sub-session is a node around it,
  joined to the master by a line.
- Each node shows its name, a short state, and its steps done (`3/6`) when it has a task list.
- States:

| State | Means | Look |
| --- | --- | --- |
| Master | the coordinator | its own colour, always highlighted; its state is in its text |
| Working | a turn is running, or its background subagents still are | bright highlight; pulses when Motion is on |
| Waiting | it needs the user: an approval, a question it asked with the question tool, an error that ended its turn, or a turn that ended with steps left on its task list | another colour, dimmer than working |
| Idle | its turn has ended with nothing left on its list, or the user stopped it | no highlight |

- State is always written as text too, never by colour alone. Waiting says why: `Needs your OK`,
  `Has a question`, `Stopped on an error`, `2 steps left`.
- A plain-text question at the end of a turn with no steps left shows as Idle: telling it apart would
  need a model call.
- `Took 14s` is written once the turn and its background subagents are all over.
- **Messages.** When one session messages another, a dot glides along the line between them for about
  a second. Real delivery is expected to be too fast to see, so the glide has a fixed length and the
  real times are written on the receiving node: `1 queued` while it waits, `Processing` once taken
  in, then `Took 14s`. These words change on events; no clock ticks on screen.
- Between two sub-sessions, a dashed line appears for the length of the glide.
- The task a session is started with is a message to it, and the end of its turn, which the app reports
  to the session that started it, is one back. Found in the first real try: most groups send no others.
- A changed drawing loads for 0.4 seconds behind the one on show, then takes its place. A dot sets off
  0.8 seconds after it is seen, when its drawing is sure to be on show.
- Messages between the same two sessions sent within a second travel as one dot with a count.
- **Only unarchived sessions show, the master included.** Archiving one removes its node, its lines and its
  details view; unarchiving brings it back. As today, it shows up to 12 sessions and drops sub-sessions
  quiet for over 24 hours. It must stay readable with 12 nodes in a pane 320 pixels wide.
- The drawing, its texts and its buttons grow with the pane, up to twice their size, as far as its
  width and height let them. In a low pane it scrolls before its texts get small.
- In a sub-session the same diagram shows, with "this session" marked.
- **Who is in the middle:** in a master, itself. In a sub-session, its master; if several match, the one
  active most recently. A sub-session that started sessions of its own is in the middle of its own
  diagram, with its master as one more node, marked "Master".
- A master stays in the middle while any of its sub-sessions is listed, even when quiet for over 24
  hours. If it is archived or not found yet, the middle is an empty outline that says `No master`.
- In a session outside any group the pane keeps today's list, since there is no master to centre on.

## Second layer: session details

Clicking a node, the master included, replaces the diagram with that session's details:

- **Back** returns to the diagram. **Open session** shows that session in the app.
- its name, state and folder
- **Tasks:** its full task list (done, running, not started), and what it finished earlier
- **Files:** the folders it works in and the files it touched last
- **Subagents:** when it has any, with their state and progress
- **Context:** how full its context window is, as a bar with the percentage and the token counts, from
  the figures Claude Code already keeps (`$.session.usage`, `session.measure`). No model call.

There is no message list here: messages show on the diagram only.

The details stay live while open.

**Open session** calls the desktop app's own tool, `mcp__ccd_window__open_session_in`, with the
session's `local_…` id. It uses `focus` for a session this one started. The app allows only `split` for
others, and may ask the user first. If the tool is missing or refuses, the pane says so in one line
and names the session to pick in the sidebar. The button is hidden for the session you are already in.

## Motion switch

- A small **Motion** button in the pane, on by default, remembered for all sessions.
- On: working nodes pulse, dots glide.
- Off: no pulse. Highlights and gliding dots stay.
- When the system asks for less motion, that wins: no pulse and no dot, whatever the switch says. The
  line lights up for a moment instead, and the button says motion is off in the system settings.
- With several panes open, the others may pick up a change the next time they check.

## `/subs` as a short summary

Today it prints every step, folder and file of every session, which is hard to read on a phone. It
becomes a summary that fits one phone screen for a usual group:

```
6 sessions: 1 waiting, 2 working, 3 idle

! auth-service 3/5: needs your OK
▸ billing-api 2/4: Fix the rounding
▸ search 1/4: Compare three index designs

Idle: web-app, infra, mobile-app
```

- Waiting sessions come first, then working, each on one line: name, steps done, and why it waits or the
  step it is on, cut to about 40 characters. `1 queued` is added when messages wait.
- Idle sessions share one line of names. A group with nothing waiting or working is just that line and
  the count.
- No folders, files, finished steps or subagents here. In a sub-session the master is listed first.
- `/subs <name>` prints one session's details: tasks, files, subagents and context, as in the pane's
  second layer, one short line each. Part of a name is enough; if several match, it lists them.
- The text must read well in a proportional font: no columns, no bars, no deep indents.

## Turning the pane off and on

- `/subs off` closes the pane and stops it opening by itself, in every session, until turned back on.
  Other open panes close the next time they check.
- `/subs on` turns it back on and opens it here.
- `/subs` alone prints the summary, also from mobile. It opens the pane too, unless the pane
  is off; then it adds one line saying so and how to turn it on.
- `/sub-sessions` takes the same words.
- While off, sessions write no status files, nothing checks or draws, and `/subs` reads chat histories
  the old way, only when it runs.
- Closing the pane with its own close button only closes it in that session, as today.
- The guard, the master's role and the notes to sub-sessions are not affected.

## Where the data comes from

Each session in a group writes one small status file, only when something changes, to
`~/.claude/master-session-live/`. Open panes read those files. Nobody rereads chat histories for the
live view.

- A status file holds: conversation id, app session id, role, group ids, title, folder, state, task
  list, finished steps, folders and files touched, subagents, context use, and the messages it sent and
  received in the last few minutes with their times, which the dots and node texts need. **No message
  text and no file contents.**
- Changes come from the plugin's own events: a turn starting or ending, a tool call, a message leaving
  (`session.send`, and the app's `mcp__ccd_session_mgmt__send_message` tool) or arriving
  (`session.receive`), a new context measurement, and a prompt that needs the user.
- Writes are grouped: at most one a second per session, and state changes go first.
- A visible pane checks the files' size and time twice a second, and reads only the ones that changed.
- A reader can meet a half-written file. It keeps the last good version and tries again.
- A session that crashed must not stay "working". A session that works, needs an OK or has a question
  refreshes its file once a minute. Silent for 3 minutes, a working one shows as idle; a waiting one
  after 10.
- Role and group are worked out when a session's first prompt arrives (a sub-session's group is named
  there), and again on a `/clear`, a registration or starting a sub-session. A sub-session whose master
  isn't found yet checks again every 30 seconds until it is.
- Archiving or renaming a session in the app shows within 30 seconds, not one: it is known only from the
  app's own records, checked at that pace while the pane is visible.
- Sessions with no status file (started on an older version) are read the old way: once when the pane
  opens, then every 30 seconds while it is visible.
- Status files untouched for 24 hours are deleted. Only files this plugin wrote are ever deleted.
- `/subs` reads fresh data when it runs.

## Resource limits

- No tokens and no network.
- Pane closed or behind another tab: no checking and no drawing.
- Pane turned off with `/subs off`: no status files either.
- Data collection plus drawing with Motion off: under 1% of one core while the group is quiet, under
  3% while busy, measured with 6 sessions.
- The pulse costs extra by the user's choice: about 10% of one core while something works, in a rough
  browser test. If the real pane goes well over that, make the pulse cheaper before anything else.

## First step: prove the risky parts in the real pane

Before building the rest, a throwaway check of:

1. whether a pulse stays smooth when the diagram updates (an updated drawing may restart animations)
2. whether each node can be clicked on top of an SVG drawing
3. whether a pane in a session that isn't on screen knows it, so that hidden sessions rest
4. how the plugin best learns that a session needs the user (`$.session.state` looks right), and how the
   system's less-motion setting reaches an SVG in a pane
5. whether Open session works from a button
6. the real CPU cost, with Motion on and off

If 1 fails, highlights update without the pulse restarting visibly, or the pulse is drawn separately.
If 2 fails, a row of session buttons sits under the diagram. Bring other failures back to the user.

## Approaches considered

**How it moves**

- **A. Only on events.** Cheapest, dots only.
- **B. Always alive.** Dots, and working nodes pulse. **Picked by the user**, with an on/off switch,
  on by default. Off gives A.
- **C. No movement.** Lines light up. Loses direction and counts; used for reduced motion.

**How it gets data**

- **Status files written on events.** **Recommended, and presented to the user as a rule the build
  follows.** Cheap, exact message times.
- **Reread chat histories every second.** No new files, but an estimated 1.3 cores with 6 busy sessions.
- **Keep the 30-second refresh.** Cheapest change, but not real-time.

## Decided by the user

The diagram with the master in the middle; message dots; working, waiting and idle looks; real-time;
low resource use; version B with a switch that is on by default; the second layer as one details view
with tasks, files, subagents and context, plus Back and Open session; only unarchived sessions; a command
that turns the pane off; `/subs` as a short summary that is easy to read on a phone.

## Calls made here, open to correction

- "Waiting" means the session needs the user. That includes a turn that ended with steps left, as in
  today's pane.
- The system's less-motion setting beats the switch.
- `/subs <name>` gives one session's details, since the summary leaves them out.
- The command is `/subs off` and `/subs on`, and applies to every session.
- "Context" means how full the context window is.
- No message text is stored.
- Off keeps the dots. Reduced motion lights the line.
- VS Code, and sessions outside a group, keep the list.

## Left to the builder

File layout, colours in line with the app's theme, node placement for many sessions, file format,
exact wording of short states. Existing tests must keep passing, new behaviour gets tests, and the
README section "What it reads, writes and changes" must be updated for the new files.
