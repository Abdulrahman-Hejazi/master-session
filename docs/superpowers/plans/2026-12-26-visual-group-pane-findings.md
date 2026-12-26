# Real-pane checks: findings

Checked 2026-12-26 in the desktop app (Claude Code 2.1.358, Windows, 6 logical cores) with a throwaway mod.

## Build it this way

- **Diagram, pulse and dots:** one `Svg` with `isInteractive`, animated by CSS inside the SVG. No `Client` overlay.
- **Pulse:** `animation-timing-function: steps(10)` over 1.5 s, on `transform` and `opacity`. Never SMIL on `r`, and never smooth: both cost too much.
- **Redraws:** a new `source` starts animations over. Give each animation a negative `animation-delay` (or SMIL `begin`) worked out from the clock, so it carries on where it was.
- **Clicks:** a plain `Button` holding a small Box, in an absolute Box over the `Svg`. Hooks can't learn the size of a cell, and a `Client` measures the drawing as 1 row high, so don't place by cells. Give each absolute Box `top={0} left={0}`, a width and height in **whole** percent (fractions are refused) reaching the node's right and bottom edge, and align its button to the end. Order them by x + y, largest first, so no Box covers another's button.
- **Hidden pane:** `$.ui.panes()` gives `isShown: false` both behind another tab and when the session isn't on screen. Stop on that.
- **Less motion:** a `Client` reports `isMotionReduced` to the plugin through `surface.post`; also keep `@media (prefers-reduced-motion: reduce)` in the SVG.
- **Settings:** `$.store` is shared by running sessions.

## Learned in the first real try

- **An `isInteractive` Svg needs a height.** Without one the app gives its frame 150 pixels, whatever the
  types say, and the drawing shrinks into it while the buttons keep the full width.
- **`color="transparent"` on a Text draws in plain ink.** A button's invisible content is an empty Svg
  picture, sized in pixels like its circle, not a Box sized in cells.
- **`bodyColumns` and `bodyRows` tell the pane's size** well enough to choose the drawing's: a column was
  about 7.8 pixels.
- **The app swaps a changed `isInteractive` Svg without waiting for the new one to load**, so each change
  blinked: 12 changes gave 24 blank frames with the app's own swap code in Edge. An Svg whose props and
  place among its parents stay the same is kept. So the old one stays while the new one loads out of
  sight: no blank frames, also with 5 of 6 cores busy (2 with a second browser on top).
- **Most groups never use the message tool.** A task goes with `start_session`, and the app reports the
  end of a turn by itself. Both set off a dot now.

## Answers

| # | Question | Result |
| --- | --- | --- |
| 1 | Pulse and dots | SMIL and CSS both run. The user looked at it and said the movement looks good |
| 2 | Clicks | Presses on nodes over the diagram arrive (web-app, billing-api) |
| 3 | Hidden panes | See above. Off screen, `$.session.surfaces()` is also empty |
| 4 | Needs the user | `AskUserQuestion` gives `waiting`, `input needed`. A permission prompt was not seen; the types name `permission prompt` |
| 5 | Messages | `session.send` has `to` as the sender wrote it (an id or a name) and the delivery result. `session.receive` has `origin.kind` `peer` and no sender field; the sender is in the text's `from="…"`: `local_…` for app sessions (seen in transcripts), `uds:…` for a command-line one. A message arriving mid-turn is taken in at `session.append` door `delivery`, about 4 s later here |
| 6 | Open session | The user said it opened, but the mod logged no press or result. **Not proven yet** |
| 7 | Less motion | `isMotionReduced` arrives (`false` here). Not tried with the system setting on |
| 8 | Shared settings | Yes: a key set in one session was seen by another running one within 10 s |
| 9 | CPU | Below |

## CPU

Percent of one core, renderer plus GPU process, median of five 5-second samples each. Rough: other sessions were running.

| Pane | CPU |
| --- | --- |
| Still | under 1 to 5 |
| One dot every 20 s | 3 |
| A state change every second, a dot every 5 s | 7 |
| Pulse, SMIL plus smooth CSS | 34 |
| Pulse, smooth CSS | 21 |
| Pulse, smooth CSS with `will-change` | 13 |
| **Pulse, CSS in 10 steps** | **6** |
| Pulse, CSS in 5 steps | 6 |
| Pulse, 10 steps, drawn as an image | 11 |
| Pulse, `Client` at 15 frames a second | 18 |
