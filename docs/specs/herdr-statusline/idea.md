---
status: approved
research: false
appetite: small
---

# Show the darkf run status in herdr's pane sidebar

## Problem

The owner runs darkf workflows inside opencode panes under herdr. The run's
status is visible only inside opencode, in the band. Outside it — another
pane, scrolled output, a different workspace — herdr's sidebar shows only the
generic agent state, not where the run stands. The owner must switch to the
opencode pane to check on a run.

## Goals

- G-1: While a darkf run is live, herdr's sidebar shows the same one-line
  status the band shows inside opencode.

## Core elements

- E-1: A herdr reporter in darkf-opencode-plugin. On each poll tick it maps
  the band's classification to herdr's states and sends one `pane.report_agent`
  write to herdr's socket, only when state or message changed.
  - Confirmed by: with a run live, herdr's sidebar shows the opencode pane as
    `working` with the band's line (for example `darkf: implement (verify, 120s)`),
    without opening opencode. On a stall or crash it shows `blocked`; on a
    finished run it shows `done`.

## Non-goals

- No herdr-side changes: no config, no `herdr integration install`, no new
  herdr features.
- No native session restore (`pane.report_agent_session`, resume argv).
  Herdr's own opencode integration owns that.
- No pane metadata (title, tokens, state labels).
- No change to the band, sidebar, or overlay inside opencode.

## Existing behavior

- `opencode-visualizer` owns the compact band and the summary-line vocabulary
  (`darkf: <state> (<phase>, <elapsed>s)`, stall, crash, workflow error,
  finished, `N darkf runs active`). The reporter reuses that classification
  verbatim; it does not invent a second vocabulary.

## Platform principles

- Herdr works as before. The plugin only writes to herdr's documented socket
  API.
- The plugin stays inert outside herdr: no reporter activity when
  `HERDR_ENV`, `HERDR_SOCKET_PATH`, or `HERDR_PANE_ID` are missing.
- Reporter failures never affect opencode or the band: fire-and-forget socket
  writes, no thrown errors.

## Decisions

- D-1: Report through herdr's existing `pane.report_agent` socket method, with
  no herdr-side install or config. Reason: herdr already renders reported
  states (the claude hook proves the path), and the owner wants herdr
  unchanged.
- D-2: Map the classification to herdr states — running or starting →
  `working`, stall, crash, or workflow error → `blocked`, finished → `done`,
  no live run → report nothing. Reason: mirrors the band's semantics.
- D-3: V1 scope is state plus message only. Reason: smallest change that
  meets G-1.
- D-4: On a clean plugin dispose, clear the pane's reported state (report
  `idle`). On a crash, accept the lingering state. Reason: a clean exit can
  afford the extra write; a crashed session never runs dispose, and
  restarting opencode re-reports the live state, which restores a clean
  state either way.

## Open questions

- none
