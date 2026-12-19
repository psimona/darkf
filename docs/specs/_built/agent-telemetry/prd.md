---
status: approved
related: [journal, per-node-runner]
---

# PRD: Agent telemetry: the model at dispatch and usage at exit

## Problem

Downstream analytics and the OpenCode plugin cannot tell which model an agent dispatch used. The journal records the runner and its kind when a dispatch starts. It records token usage when the node exits. It records no model. Thus a reader cannot connect token use to a model, or compare one model with another across dispatches.

## Goal

- The journal records the model of each agent dispatch when the dispatch starts.
- The journal holds the token usage of the accepted attempt at node exit, before routing. The engine accepts the result and routes on. A crashed node and a runner that reports no usage write no usage record.

## Scope

- In: the model in the `node-started` record of an agent dispatch.
- Out: each item in the Non-goals list.

## Non-goals

- NG-1: `darkf report`, the run fold and the OpenCode plugin do not show the model or the usage. Downstream specs own those views.
- NG-2: The system does not read the effective model from the output of the runner. The pin is the source.
- NG-3: The model pin rule does not change. `darkf validate` and the run start still reject an agent state without a pin.
- NG-4: There is no new record type, no separate telemetry stream and no new value of `JOURNAL_FORMAT_VERSION`.
- NG-5: The token usage fields do not change, and the records for nudges do not change.

## Requirements

- REQ-1 (Must): When an agent dispatch starts, the system shall record the effective model as `model` in the body of the `node-started` record.
  - Check: after a run, open `.darkf/run/<runId>/record/journal.jsonl`. The `node-started` line of each agent dispatch shows the model. A state with no model in its own `agent` settings records the workflow default `agent` model. A state with its own pin records that pin. A nudge adds no second `node-started` record.
- REQ-2 (Must): When a script dispatch starts, the system shall record no `model` field in the body of the `node-started` record.
  - Check: the `node-started` record of a script visit has no `model` field.

## Decisions

- D-1: Only the journal holds the model and the usage. The change extends `node-started`, so a reader needs no second source.
- D-2: `model` is on the `node-started` record that the `journal` spec owns. In that spec, a nudge opens no new visit.
- D-3: The effective model follows the default `agent` settings rule of `per-node-runner`. The recorded value thus agrees with the model that the runner receives.
- D-4: The model pin rule of `per-node-runner` stays. `darkf validate` and the run start still reject an agent state without a pin. Thus it reads no model from the runner and has no fallback model.
- D-5: Token usage stays as the code does it today. Only an accepted attempt that routes on gets an `agent-usage` record, at node exit and before routing. A crashed node and a runner that reports no usage write no usage record. This rule replaces the "per attempt" wording and the three-attempts check of requirement 16 of the `journal` spec. A nudge gets no record. The second goal thus needs no new requirement.
- D-6: The change only adds an optional field, so `JOURNAL_FORMAT_VERSION` stays the same.
- D-7: The record registry stays closed. The engine owns the journal write.
- D-8: Telemetry never changes the outcome of a run and never blocks the run.

## Open questions

none

## Changelog

- 2026-12-14: added REQ-1 and REQ-2.
