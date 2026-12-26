# Visual Group Pane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the text pane with a live diagram of the session group, a details view per session, a short `/subs`, and `/subs off`.

**Architecture:** Each session in a group publishes a small status file when something changes. A visible pane checks those files twice a second and redraws only on a change. Pure modules (state rules, layout, SVG, text) hold the logic; thin modules touch `$`.

**Tech Stack:** Claude Code hooks module in TypeScript/TSX, `claude-code/testing`, no dependencies.

**Spec:** `docs/superpowers/specs/2026-12-26-visual-group-pane-design.md`
**Look:** `<work>\pane-demo\layers.html` (throwaway; copy proportions and colours' roles, not code)

## Global Constraints

- No model calls, no network. No message text and no file contents in status files.
- Status files live in `<config dir>/master-session-live/`; delete only files this plugin wrote, untouched for 24 hours.
- At most one write a second per session. A visible pane checks every 500 ms. A hidden or closed pane does nothing.
- A working session refreshes its file every 60 s; one silent for 180 s shows as idle.
- Under 1% of one core quiet, under 3% busy with Motion off and 6 sessions; the pulse about 10% more at most.
- Up to 12 sessions, readable at 320 px wide. Only unarchived sessions, the master included.
- The terminal, VS Code and mobile surfaces, and sessions outside a group, keep today's list.
- The guard, the skill's rules and the notes to sub-sessions don't change; only the skill's section 7, which describes the pane, is updated. The 38 current tests keep passing, with two exceptions: the pane tests that mount a group on `desktop` move to `terminal` (Task 6), and the ones that pin the old `/subs` text are replaced (Task 7).
- Work on branch `visual-pane` in `<work>\master-session`. Commit there, never push. Commit messages end with the session's attribution line.
- Checks for every task: `claude plugin test .` (all pass) and `claude plugin validate .` ("Validation passed").

## Review Focus

1. A session name with `<`, `&`, quotes, an emoji or 80 characters: the diagram still draws, shortened, showing the same characters. (Task 3)
2. A half-written, corrupt or foreign file in the live folder: the last good state stays; a foreign file is neither shown nor deleted. (Task 5)
3. The computer sleeps, or a session is killed mid-turn: it turns idle, and waking up doesn't fire a burst of old dots. (Tasks 1, 5)
4. Two sessions with the same name, or one renamed while its details are open: nodes and details follow the session, not the name. (Tasks 3, 6)
5. A message to a session outside the group, or one addressed by a name: no dot, no error. (Tasks 4, 5)

## Files

| File | Responsibility |
| --- | --- |
| `types/index.d.ts` | Adds `LiveStatus`, `LiveMessage`, `LiveAgent`, `LiveState`, `WaitReason`, and the new state keys |
| `hooks/live.ts` (new) | Pure: state rules, short texts, reading and checking a status record, group membership |
| `hooks/diagram.ts` (new) | Pure: node placement and the SVG source |
| `hooks/publish.ts` (new) | Collects this session's events and writes its status file |
| `hooks/watch.ts` (new) | Reads the group's status files for a visible pane; falls back to transcripts |
| `hooks/pane.tsx` (new) | Draws the diagram, the details, and today's list (moved from `register.tsx`) |
| `hooks/settings.ts` (new) | The two saved settings: motion, pane on/off |
| `hooks/summary.ts` | Rewritten: short summary and one session's details |
| `hooks/sessions.ts` | Adds the app session id lookup; exports the role and group step on its own |
| `hooks/register.tsx` | Wiring only: events, commands, guard |

---

### Task 0: Prove the risky parts in the real pane (throwaway)

**Files:**
- Create: `<home>\.claude\dev-mods\<session id>\pane-spike\` (the folder the `plugin-authoring` skill names; load that skill first). Not in the repo.
- Create: `docs/superpowers/plans/2026-12-26-visual-group-pane-findings.md`

**Produces:** the findings file. Tasks 3 to 6 follow its answers.

- [ ] **Step 1:** Build a mod with one pane, opened by `/pane-spike`: seven fixed nodes drawn as in the demo, a timer that changes one node's state every 3 s, one message dot every 5 s, and a line of plain text showing the latest readings.
- [ ] **Step 2:** Answer each question in the findings file, with what was tried and what was seen:
  1. **Pulse and dots.** Does `Svg` with `isInteractive` run SMIL, and does the animation restart when `source` changes? If it does, try the pulse and dots in a `Client` with absolutely placed Boxes over a still `Svg`.
  2. **Clicks.** Can an absolutely placed plain `Button` over the `Svg` be pressed at each node? If not: a row of session buttons under the diagram.
  3. **Hidden panes.** What do `$.ui.panes()` `isShown` and `isPlaced` say when the pane is a tab behind another, and when its session isn't on screen?
  4. **Needs the user.** What does `session.state` report, with which `waitingFor`, for a permission prompt, for `AskUserQuestion`, and while a background subagent runs?
  5. **Messages.** For a `SendMessage` from another session: what do `session.send` (`to`) and `session.receive` hold, is the sender's `local_` id in the received text, and which `session.append` door marks the moment a queued message is taken in? Does the app's `send_message` tool raise the same events?
  6. **Open session.** Does `$.tool.call({ tool: 'mcp__ccd_window__open_session_in', session_id, target: 'focus' })` from a press show a session this one started, and `split` another one?
  7. **Less motion.** Does `@media (prefers-reduced-motion: reduce)` apply inside the `Svg`? Can a `Client` report `isMotionReduced` to the pane?
  8. **Shared settings.** Does a `$.store.set` in one session show up in `$.store.get` in another that is already running?
  9. **CPU.** The app's CPU over 30 s with the pane hidden, shown and still, shown with one dot a minute, and shown pulsing.
- [ ] **Step 3:** Ask the user to look at the pane and say whether the movement is good.
- [ ] **Step 4:** Gate. If a finding changes what the user would see, beyond the fallbacks above, stop and ask them. Otherwise write the chosen mechanism for pulse, dots, clicks and less motion at the top of the findings file.
- [ ] **Step 5:** Delete the spike folder. Create branch `visual-pane` and commit the spec, this plan and the findings: `docs: visual pane design, plan and findings`.

### Task 1: State rules

**Files:** Create `hooks/live.ts`, `tests/live.test.ts`. Modify `types/index.d.ts`.

**Interfaces, produces:**

```ts
type LiveState = 'working' | 'waiting' | 'idle'
type WaitReason = 'approval' | 'question' | 'error' | 'steps'
type LiveAgent = { id: string; title: string; status: string; done: number; total: number }
/** peer: the other session's app id (`local_…`), or '' when unknown. */
type LiveMessage = { id: string; direction: 'sent' | 'received'; peer: string; at: number; takenAt?: number }
type LiveStatus = {
  v: 1; id: string; appId: string; role: Role; groups: string[]; startedTitles: string[]
  title: string; cwd: string; state: LiveState; why: WaitReason | null; steps: PlanStep[]
  finished: string[]; files: Touch[]; agents: LiveAgent[]; messages: LiveMessage[]
  context: { tokens: number; window: number; percent: number } | null
  tookMs: number | null; at: number
}
// hooks/live.ts
export const STALE_MS = 180_000
export function deriveState(now: { status: 'busy' | 'waiting' | 'idle'; waitingFor?: string; endReason?: 'answer' | 'aborted' | 'refusal' | 'error'; steps: PlanStep[] }): { state: LiveState; why: WaitReason | null }
export function settle(status: LiveStatus, now: number): LiveStatus   // a silent working session becomes idle
export function stateText(status: LiveStatus): string
export function parseStatus(text: string): LiveStatus | null          // null unless v is 1 and every field has its type
export function inGroup(me: { role: Role; groups: string[]; startedTitles: string[]; title: string }, other: LiveStatus): boolean
export function fromTranscript(view: WorkView, appId: string): LiveStatus
```

- [ ] **Step 1: Write the failing tests.** `deriveState` as a table:

| status | waitingFor | endReason | steps left | expect |
| --- | --- | --- | --- | --- |
| busy | – | – | yes | working, null |
| waiting | permission prompt | – | – | waiting, approval |
| waiting | sandbox request | – | – | waiting, approval |
| waiting | input needed | – | – | waiting, question |
| idle | – | error, and refusal | no | waiting, error |
| idle | – | answer | yes | waiting, steps |
| idle | – | aborted | yes | idle, null |
| idle | – | answer | no | idle, null |
| idle | – | none yet | no | idle, null |

  A last running step with nothing pending counts as done once the turn ended (`stepsOf`). `stateText`, first match wins: `Needs your OK`, `Has a question`, `Stopped on an error`, `2 steps left` (`1 step left`), `1 queued` (received messages without `takenAt`), `Processing` (working, with a taken message), `Working`, `Took 14s` (`2m`, `1h` from 60 s and 60 min), `Idle`. `settle`: working and 180,001 ms old gives idle; 179,999 ms doesn't; waiting never changes. `parseStatus`: `''`, `'{"v":1'`, `'[]'`, `'{"v":2}'` and a record with `steps: 'x'` give null. `inGroup`: a shared group; a master whose `startedTitles` holds the other's title; a sub-session whose title is in a master's `startedTitles`; otherwise false. `fromTranscript`: active is working; `turn ended` with steps left is waiting/steps; quiet is idle; `context` null.
- [ ] **Step 2:** Run the tests. Expected: FAIL, `hooks/live` not found.
- [ ] **Step 3:** Implement. Reuse `stepsOf` from `parse.ts` and `stateOf` from `look.ts`.
- [ ] **Step 4:** Run the tests: all pass. Commit: `Add the live session state rules`.

### Task 2: Settings

**Files:** Create `hooks/settings.ts`, `tests/settings.test.ts`.

**Interfaces, produces:** `readSettings($): Promise<Settings>`, `saveSetting($, key: keyof Settings, value: boolean): Promise<void>`, with `type Settings = { motion: boolean; pane: boolean }`. Kept in `$.store` under `motion` and `pane`, cached for 5 s of `$.clock.now()`; a save updates the cache at once.

- [ ] **Step 1: Failing tests** with `mock.store` and `mock.clock`: an empty store gives `{ motion: true, pane: true }`; a stored `'yes'` counts as unset; a value changed underneath shows after 5,001 ms and not before; a store that rejects gives the defaults.
- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement. **Step 4:** Run: pass. Commit: `Add saved settings for the pane`. If finding 8 was no, keep the same functions over `<config dir>/master-session-live/settings.json`.

### Task 3: The diagram

**Files:** Create `hooks/diagram.ts`, `tests/diagram.test.ts`.

**Interfaces, consumes:** `LiveStatus`, `stateText`. **Produces:**

```ts
type Placed = { id: string; x: number; y: number; r: number; label: { x: number; y: number; width: number; height: number } }
export function place(ids: string[], width: number): { width: number; height: number; center: Placed; nodes: Placed[] }
type Dot = { from: string; to: string; count: number }
type Scene = { center: LiveStatus | null; others: LiveStatus[]; ownId: string; dots: Dot[]; motion: 'pulse' | 'still' | 'reduced'; width: number }
export function drawDiagram(scene: Scene): { source: string; alt: string; layout: ReturnType<typeof place> }
export function shorten(name: string, max: number): string   // by whole characters, ends in …
```

- [ ] **Step 1: Failing tests.**
  - `place` for 1 to 12 ids at 320 and 420 wide: everything inside the bounds; no node or label box overlaps another; the centre radius is larger; the same ids in another order keep their places.
  - `drawDiagram`: each state has its class (`master`, `working`, `waiting`, `idle`); every node's state text is in the source; `3/6` shows only with a task list; no centre gives `No master`; `ownId` is marked `this session`; a sub-to-sub dot adds a dashed line; `count: 4` writes `4`; `pulse` animates only working nodes, `still` keeps dots without a pulse, `reduced` has no moving element and lights the line.
  - Names `a<b>&"c"`, `🚀 rocket` and 80 characters: the source has no raw `<b>`, parses as XML in the test by balanced tags, and stays under 131,072 characters with 12 nodes.
  - Two sessions named `api` give two nodes with their own ids.
- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement, with the mechanism the findings chose. Place nodes on an ellipse that grows taller from 9 sessions on, so labels keep their size. Colours are the theme's where the surface allows it, otherwise light and dark pairs through `prefers-color-scheme`.
- [ ] **Step 4:** Run: pass. Commit: `Draw the session group as a diagram`.

### Task 4: Publish this session's status

**Files:** Create `hooks/publish.ts`, `tests/publish.test.ts`. Modify `hooks/sessions.ts`, `hooks/register.tsx`.

**Interfaces, consumes:** Tasks 1 and 2. **Produces:**

```ts
// sessions.ts
export async function findMe($, now: number): Promise<Me & { startedTitles: string[]; title: string; appId: string }>
export const liveDir: ($) => Promise<string>
// publish.ts
export function hookPublisher(on: Parameters<Register>[0]): void
export const liveFileName: (status: { appId: string; id: string }) => string   // `<appId or id>.json`
```

- [ ] **Step 1: Failing tests** with `mock.clock`, mocked `fs.*` and a sub-session's first prompt:
  - A turn start writes `working`; its end writes `idle` with `Took` data only when a message was being processed.
  - Ten tool calls in one second give at most two writes, and the last write holds the last state.
  - `session.state` waiting writes `why: 'approval'`; an errored turn writes `why: 'error'`.
  - `session.send` to `local_x` that was delivered adds a `sent` record with that peer; one addressed by a name has peer `''`; one that wasn't delivered adds nothing. The app's `send_message` tool counts the same. The message text appears nowhere in any write.
  - A received message is queued until taken in, then has `takenAt`.
  - Messages older than 5 minutes are dropped, unless still queued.
  - A role of `none`, or the pane turned off, writes nothing.
  - A working session with no events writes again after 60 s; an idle one doesn't.
  - The role is found when the first prompt arrives, and again after a `/clear`, a registration and a `start_session` call; a sub-session without a master tries again every 30 s until it has one.
  - A failing write never blocks or fails the tool call it came from.
- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement. Split `findMe` out of `readSessions` without changing what `readSessions` returns. Keep a task list with `applyPlan`, `retired` and `addTouch`; context comes from `session.measure`; subagents from `$.agent.list()` and `agentWork`. The guard's `tool.call` hook stays first and unchanged.
- [ ] **Step 4:** At `session.start`, delete files in the live folder that parse as this plugin's and are untouched for 24 hours. Test: a foreign `notes.json` and a recent file stay.
- [ ] **Step 5:** Run: pass. Commit: `Publish each session's live status`.

### Task 5: Watch the group

**Files:** Create `hooks/watch.ts`, `tests/watch.test.ts`. Modify `hooks/register.tsx`.

**Interfaces, consumes:** Tasks 1, 2, 4. **Produces:**

```ts
type Group = { me: Me; center: LiveStatus | null; others: LiveStatus[]; dots: Dot[] }
export async function readGroup($, now: number, options: { useFiles: boolean }): Promise<Group>   // one full read, for /subs and a pane's first draw
export function watchGroup($, onChange: (group: Group) => void): { stop: () => void }
```

- [ ] **Step 1: Failing tests** with `mock.clock` and mocked `fs.*`, counting calls:
  - Unchanged files: `fs.stat` or `fs.list` only, no `fs.read`, no `onChange`.
  - One changed file: one `fs.read`, one `onChange`.
  - Pane not shown (as finding 3 defines it), closed, or turned off: no `fs` call at all; showing it again reads at once.
  - A half-written file keeps the last good status and is read again at the next check.
  - `settle` is applied, so a killed session turns idle with no file change.
  - A new `sent` record gives one dot. Several between the same two within a second give one with a count. Records older than 5 s, already seen, or to a peer outside the group give none.
  - Centre: in a master, itself; in a sub-session, its most recently active unarchived master; in a sub-session that started others, itself, with its master among `others`; none found or archived, `null`.
  - Archived sessions are left out, checked every 30 s. Sub-sessions quiet for over 24 hours are left out; the master isn't. More than 12: the most recent stay.
  - A session with no status file comes from its transcript through `fromTranscript`, read once and then every 30 s.
- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement. **Step 4:** Remove the 30-second refresh of every session from `register.tsx`; the role check in Task 4 replaces it. A session outside a group reads its list every 30 s only while its pane is shown.
- [ ] **Step 5:** Run: pass. Commit: `Follow the group from status files while the pane is visible`.

### Task 6: The pane

**Files:** Create `hooks/pane.tsx`, `tests/diagram-pane.test.tsx`. Modify `hooks/register.tsx`, `types/index.d.ts`.

**Interfaces, consumes:** Tasks 2, 3, 5. **Produces:** `hookPane(on): void`; state keys `group` (`Group`) and `opened` (`string | null`, a session id). Button keys: `node:<id>`, `back`, `open-session`, `motion`.

- [ ] **Step 1: Failing tests** with `$.ui.mount` on `desktop`:
  - The diagram shows with its `alt` text, the count line `2 working, 1 waiting, 3 idle`, and `Motion: on`.
  - Pressing `node:<id>` shows that session's name, state, folder, then **Tasks**, **Files**, **Subagents**, **Context** in that order, with `2 of 5 done` and `59% full, 118k of 200k tokens`. `back` returns.
  - Empty parts say `No task list yet`, `None touched yet`, `None running`, `Not measured yet`.
  - Details follow a rename and new steps. If the session is archived or gone, the pane goes back to the diagram.
  - `motion` saves the setting and changes its label. With less motion on in the system it reads `Motion: off (system setting)`.
  - `open-session` calls the tool with `focus` for a session this one started and `split` for others, using the app id. It is absent for this session and when there is no app id. A refusal shows `Couldn't open it from here. Pick "billing-api" in the sidebar.`
  - `terminal`, `vscode` and `mobile`, and role `none` on `desktop`, draw today's list.
- [ ] **Step 2:** Run: FAIL. **Step 3:** Move the list code into `pane.tsx` unchanged, then add the two layers.
- [ ] **Step 4:** Run: pass, the old pane tests included; those that mount `desktop` in a group move to `terminal`. Commit: `Show the group as a diagram with session details`.

### Task 7: Short `/subs`, and turning the pane off

**Files:** Rewrite `hooks/summary.ts`, `tests/command.test.ts`. Modify `hooks/register.tsx`.

**Interfaces, consumes:** Tasks 1, 2, 5. **Produces:** `summaryText(group: Group): string`, `detailText(status: LiveStatus, now: number): string`, `findByName(group: Group, query: string): LiveStatus[]`.

- [ ] **Step 1: Failing tests.** The summary, exactly:

```
6 sessions: 1 waiting, 2 working, 3 idle

! auth-service 3/5: needs your OK
▸ billing-api 2/4: Fix the rounding
▸ search 1/4: Compare three index designs

Idle: web-app, infra, mobile-app
```

  - Counts of zero are left out; `1 session: 1 idle`; an empty group says `No sub-sessions yet.`; no task list leaves out the steps; ` · 1 queued` goes at the end; the text after the colon is cut to 40 characters.
  - In a sub-session the first line after the count is `★ platform master 2/4: Collect the results`.
  - `/subs billing` gives that session's tasks, files, subagents and context, one per line, no indent deeper than two spaces. Two matches list both names; none says `No session called "x" in this group.`
  - `/subs off` closes the pane, saves the setting and says `The pane is off in every session. Turn it back on with /subs on.` `/subs on` saves it, opens the pane and says `The pane is on.`
  - While off, `/subs` prints the summary read from transcripts (`useFiles: false`), doesn't open the pane, and ends with `The pane is off. Turn it on with /subs on.` No session opens the pane by itself.
  - `/sub-sessions` behaves the same for each.
- [ ] **Step 2:** Run: FAIL. **Step 3:** Implement, and close other open panes when `readSettings` turns to off. **Step 4:** Run: pass. Commit: `Make /subs a short summary and add /subs off`.

### Task 8: Docs, version and the real thing

**Files:** Modify `README.md`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `skills/master-session/SKILL.md` (section 7 only, which describes the pane).

- [ ] **Step 1:** README: rewrite "The pane" and "Commands"; in "What it reads, writes and changes" add the live folder, what a status file holds and doesn't, the 24-hour clean-up, the two settings, and the app tool Open session calls. Version `0.5.0`.
- [ ] **Step 2:** Run all tests and the validation.
- [ ] **Step 3:** Ask the user before loading it in place of the installed plugin (their marketplace folder `<home>\.claude\my-mods\master-session` is what runs today).
- [ ] **Step 4:** With a real master and at least two sub-sessions, check: a message dot each way; waiting on an approval; archive and unarchive; each details part; Open session; Motion; `/subs`, `/subs <name>`, `/subs off` and `on`, also from the phone.
- [ ] **Step 5:** Measure CPU with 6 sessions: quiet, busy with Motion off, busy with Motion on. Compare with Global Constraints and write the numbers in the findings file. Over the limit: fix before going on.
- [ ] **Step 6:** Commit: `master-session 0.5.0: a live diagram of the group`. Show the user the result. Pushing and releasing are theirs to decide.
