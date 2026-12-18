---
status: approved
research: false
appetite: small
---

# Agent telemetry: the model at dispatch and usage at exit

## Problem

Downstream analytics and the OpenCode plugin cannot tell which model an agent
dispatch ran on. The journal records the runner and its kind when a dispatch
starts, and token usage when the node exits, but it records no model. Without
the model, a reader cannot attribute token use to a model or compare models
across dispatches.

## Goals

- G-1: The journal records the model of each agent dispatch when it starts.
- G-2: The journal holds token usage at the exit of an agent node, before
  routing, for the accepted attempt only.

## Core elements

- E-1: The `node-started` record carries `model` for agent dispatches.
  - Confirmed by: after a run, the `node-started` line in
    `.darkf/run/<runId>/record/journal.jsonl` shows the model for each agent
    dispatch.
- E-2: `model` is the effective model after merging the workflow default
  `agent` bag with the state's own `agent` bag. Script dispatches carry no
  model, and a nudge opens no new `node-started`.
  - Confirmed by: a state that inherits the workflow default shows the default
    model, and a state with its own pin shows its pin. A script visit's
    `node-started` has no model, and a nudge adds no second `node-started`.

## Non-goals

- Display of the model or usage in `darkf report`, the run fold, or the
  OpenCode plugin. Downstream specs own those views.
- Reading the effective model from harness output. The pin is the source.
- A change to the model pin rule or support for unpinned agent states.
- New record types, a separate telemetry stream, or a bump of
  `JOURNAL_FORMAT_VERSION`.
- A change to token usage fields or records for nudges.

## Existing behavior

- `journal REQ-3` owns the `node-started` record and its body fields. This
  idea adds `model` to that body.
- `journal REQ-16` owns the `agent-usage` record on exit from an agent node.
  It records the accepted attempt once, before routing, and writes no record
  for a nudge.
- The built `per-node-runner` spec owns the model pin rule and the merge of
  the workflow default `agent` bag with the state's bag.

## Platform principles

- The change is additive. A new optional field on `node-started` does not
  raise `JOURNAL_FORMAT_VERSION`.
- The record registry stays closed. No new record type is added.
- The engine owns the journal write. Telemetry never changes a run's outcome
  or blocks the run.
- The model value is the pinned effective model only. There is no harness
  lookup and no fallback model.

## Decisions

- D-1: The journal is the only carrier. Extend `node-started` and add no
  separate telemetry stream or record type.
- D-2: `model` appears on `node-started` for agent dispatches only. Script
  dispatches carry none, and a nudge opens no new `node-started`.
- D-3: The value is the effective model after merging the workflow default
  `agent` bag with the state's own `agent` bag.
- D-4: The model pin requirement stays. An unpinned agent state is still
  rejected and no harness lookup happens.
- D-5: Token usage stays as `journal REQ-16` defines it: one `agent-usage`
  record for the accepted attempt at node exit, before routing, and none for
  nudges.
- D-6: Reader and display changes stay out of scope. This idea covers only
  the journal records and the engine write.

## Open questions

none
