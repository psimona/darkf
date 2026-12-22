---
status: draft
---

# opencode plugin: run overview hierarchy

## Problem

The plugin overlay shows one run at a time, with no way to see the other
runs in the project or choose which run to inspect. The breadcrumb starts
at `darkf › current run`, which does not name what each level shows.

## Hierarchy

| Level | Breadcrumb | Shows |
|---|---|---|
| Overview | `darkf` | All runs in this project |
| Run overview | `darkf › run` | One run's panels |
| Detail | `darkf › run › <panel>` | One panel's full content |

Panels at the run overview: `workflow`, `current node`, `plan`.

## Overview layout

The overview splits runs into `RUNNING` and `FINISHED` panels. Each row
shows status, name, started, ended, and duration. A running row shows `—`
for ended. The status line below a row keeps the current `compactInsight`
wording (status, current node, task progress, elapsed). One selector
moves across both panels.

```
darkf
search (title or run id)

RUNNING
❯ ⠋ running  build-backend    2026-12-21 20:25  —      15m32s
    running · tdd_red · 3/12 tasks · 15m32s

FINISHED
  ✗ failed   daemon-package   2026-12-21 19:43  19:45  1m47s
    failed exit · cannot_deliver
```

## Keyboard navigation

- Up and down move the cursor on the run overview, the run detail
  overview, and the workflow tree. Inside the plan detail panel they scroll
  the content.
- Enter and the right arrow open the selected run or panel. On the workflow
  tree they expand or collapse the selected composite node.
- Backspace and the left arrow go back one level.
- Escape closes the overlay.

## Decisions

- **D-1**: Three level names: `darkf` is the full run overview, `run` is
  one run's overview, and the last crumb names the detail view of one
  element in the run (`workflow`, `current node`, `plan`). Reason: each
  crumb names what its level shows.
- **D-2**: With one bound or single live run, open straight on
  `darkf › run`. With several live runs and none bound, show the run
  selector first. Reason: no extra step in the common case, selector only
  when the choice is ambiguous.
- **D-3**: A finished run reuses the same `run` overview with
  state-driven panels: `current node` is absent, outcome shows in the
  status title, and final plan and timing remain. Reason: one layout and
  one mental model.
- **D-4**: `needs attention` is a banner at the top of `darkf › run`, above
  the normal panels, with no separate detail level. Reason: failures stay
  visible on entering the run overview.
- **D-5**: The sidebar compact view is clickable. Clicking it opens
  `darkf › run` for the run bound to that session. Reason: one click from
  the session into the run overview.
- **D-6**: The `workflow` panel stays at the `run` overview. It holds the
  run identity and timing, and clicking it opens the workflow tree detail.
  Reason: run identity stays visible at a glance, and each panel keeps one
  detail view.
