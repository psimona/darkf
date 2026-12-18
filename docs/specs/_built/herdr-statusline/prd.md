---
status: approved
related: [opencode-visualizer]
---

# PRD: Show the darkf run status in the herdr pane sidebar

## Problem

The owner runs darkf workflows in opencode panes under herdr. Only the band in opencode shows the status of a run. The herdr sidebar shows only the general agent state. The owner must switch to the opencode pane to check a run.

## Goal

- While a darkf run is live, the herdr sidebar shows the same status line as the band in opencode.

## Scope

- In: the state and the message that `darkf-opencode-plugin` reports for its own herdr pane.
- Out: changes to herdr, to its configuration or to the views in opencode.

## Non-goals

- NG-1: Change herdr. This includes its configuration, `herdr integration install` and new functions in herdr.
- NG-2: Restore opencode sessions, with `pane.report_agent_session` or a resume command. herdr has its own opencode integration for that. This host has not installed it.
- NG-3: Report pane metadata beyond `display_agent`. No title, no tokens, no state labels.
- NG-4: Change the band, the sidebar or the overlay in opencode.

## Requirements

- REQ-1 (Must): The system shall show the band line of a live darkf run in the agent row of the herdr sidebar.
  - Check: with a live run, the agent row shows a line such as `darkf: implement (verify, 120s)`. The owner does not open opencode.
- REQ-2 (Must): When the status of one live run changes, the system shall show the matching state for the pane in herdr.
  - `working`: the run starts or runs.
  - `blocked`: a stall, a crash or a workflow error.
  - Check: cause each status and read the state in the herdr sidebar.
- REQ-7 (Must): When two or more runs are live, the system shall report the worst signal of the live runs: `blocked` when a live run has a stall, a crash or a workflow error, and `working` otherwise. When one run ends while another run is live, the live run sets the state.
  - Check: run two workflows and stall one. The pane reports `blocked` while the band line stays `2 darkf runs active`. End the run with the stall while the other run stays live. The pane reports `working`.
- REQ-8 (Must): When a live run with a report ends with success, the system shall read its end state once and report `idle` with the text `darkf: finished`.
  - Check: finish a run. The pane reports `idle` and shows `darkf: finished`.
- REQ-9 (Must): When a live run with a report ends with a crash or a failed exit, the system shall read its end state once and report `blocked` with the failure text.
  - Check: crash a run. The pane reports `blocked` with the failure text.
- REQ-6 (Must): If no run was live since opencode started, the system shall report nothing.
  - Check: start opencode under herdr with no live run. The herdr sidebar shows no darkf state or text for the pane.
- REQ-3 (Must): When opencode does a clean unload of the plugin and the plugin wrote a state before, the system shall report the state `idle` for the pane.
  - Check: close opencode during a live run. The sidebar no longer shows `working`.
- REQ-4 (Must): If one of `HERDR_ENV`, `HERDR_SOCKET_PATH` or `HERDR_PANE_ID` is not in the environment, then the system shall send nothing to herdr.
  - Check: start opencode outside herdr during a live run. The herdr sidebar shows no darkf state or text for the pane.
- REQ-5 (Must): If a report to herdr fails, then the system shall keep opencode and the band working with no error shown.
  - Check: point `HERDR_SOCKET_PATH` at a missing file. The band still shows the new status.

## Constraints and at-risk NFRs

- CON-1: herdr 0.9.5 accepts only `idle`, `working`, `blocked` and `unknown` in `pane.report_agent`. It accepts no `done`.
- CON-2: herdr renders sidebar row settings only in the expanded `desktop` sidebar. The `collapsed` sidebar and the `mobile` layout keep their `compact` layouts and show no band line.

## Decisions, assumptions and open questions

- D-1: The system reports through the `pane.report_agent` socket method of herdr, with no install and no configuration. herdr already shows states from agent reports, as with the Claude hook. The owner wants herdr unchanged.
- D-2: The states agree with the band. Running or starting is `working`. Stall, crash or workflow error is `blocked`. herdr accepts no `done`, so a completed run reports `idle` and keeps the text `darkf: finished` (D-9). With no live run and no ended run to report, the system reports nothing.
- D-3: The first version reports the state, the message and the `display_agent` metadata field. The sidebar shows the text from `display_agent`, because the pass 1 check showed that herdr shows no text from the `message` field alone. This is the smallest change that is sufficient for the goal.
- D-4: At a clean unload, the system reports `idle` to replace the old state. After a crash of opencode, the old state stays. A crashed session never unloads the plugin. A restart of opencode reports the live state again.
- D-5: The reporter uses the status lines of the band and puts a run in the same category as the band does (`opencode-visualizer`, "Compact band"). The worst-signal rule (REQ-7) and the end states (REQ-8, D-10) are the only extensions. The reporter does not use different status text.
- D-6: The reporter checks the status on each poll tick. It writes only when the state or the message changes.
- D-7: herdr works as before. The plugin only writes to the public socket API of herdr.
- D-8: The reporter sends each write once and ignores a failure. The reporter causes no error.
- D-9: A completed run reports `idle` with the text `darkf: finished`. The owner removed `done`, because herdr accepts no `done` (CON-1).
- D-10: When a run with a report ends, the system reads the end state once and reports it. Success is `idle` with the text `darkf: finished`. A crash or a failed exit is `blocked` with the failure text. A run that stays live wins. The owner wants a dead run to never keep the state `working`.

## Changelog

- 2026-12-15: first draft.
- 2026-12-15: the pass 1 decisions changed this PRD. `display_agent` metadata joins the reports (D-3, NG-3). The owner removed `done` (D-9). The worst-signal rule (REQ-7) and the end-of-run rule (D-10, REQ-8) are now requirements. REQ-1 names the agent row. CON-2 records the `collapsed` and `mobile` limits.
