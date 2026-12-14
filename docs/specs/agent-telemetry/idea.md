---
status: draft
research: false
appetite: small
---

# Agent telemetry: what one attempt reports

## Problem

A person reading a run cannot tell which model made an attempt. The journal
names the runner, not the model. The two built-in runners also differ in when
they report token counts, cost and the session id. A reader cannot tell a value
the harness did not report apart from a real zero.

A cost review, a defect analysis and a comparison of two runs all need the
model and an honest usage number for each attempt.

## Goals

- G-1: Every agent attempt in the journal names the model that ran it.
- G-2: The two built-in runners report the same four fields per attempt — model,
  tokens (input, output, cached), cost, session id — with the same meaning.
- G-3: A reader can tell a value that the harness did not report apart from a
  real zero.

## Core elements

- E-1: The model in the `node-started` body, filled by the engine from the
  effective agent bag of the state.
  - Confirmed by: `grep '"type":"node-started"' .darkf/run/<runId>/journal.jsonl`
    shows a `model` on every agent visit.
- E-2: One table that states, per runner and per field, when the value is
  present and when it is absent.
  - Confirmed by: the table matches a real run of each runner, and a field that
    the table calls absent is absent in that run.
- E-3: A test per runner that pins the reported fields against a fake CLI
  binary.
  - Confirmed by: `bun test darkf/src/kit/agents` passes, and a removed field in
    a fixture fails a named test.
- E-4: The model on each agent row of `darkf report`.
  - Confirmed by: `darkf report <runId>` shows the model beside each dispatch.

## Non-goals

- A per-model usage breakdown, the duration and the number of turns.
  `run-recording` REQ-5 owns them.
- The usage of failed and nudged dispatches. `run-recording` REQ-5 owns it.
- The model and the session of each subagent. `run-recording` REQ-3 owns them.
- The harness version. `run-recording` REQ-3 owns it.
- The session export, the trajectories and the supervisor session.
  `run-recording` owns them.
- A change to `JOURNAL_FORMAT_VERSION`. A new optional field does not raise it.

## Existing behavior

- `journal` REQ-16: the engine writes one `agent-usage` record per accepted
  attempt, with the input tokens, the output tokens, the cached input tokens
  and the cost when the harness reports one.
- `journal` REQ-3: the `node-started` body carries `runner` and `runnerKind`.
- `journal` REQ-1: the record types are a closed registry with one body type per
  record. A release of darkf adds a type.
- `per-node-runner`: an agent state selects its runner and its model. The model
  is a required pin.
- `run-recording` REQ-3 and REQ-5 (draft): the wider record of an attempt, with
  the model, the harness version, the per-model usage, the duration and the
  number of turns.

## Platform principles

- Parity: the two built-in runners report the same fields with the same meaning.
  A field is absent only when the harness gives no value.
- The engine owns every journal write. A runner reports a value, and it never
  writes a journal line.
- A new optional body field is a compatible change.
- A harness value is never invented. The runner reports what the harness gives,
  and nothing more.

## Decisions

- D-1: The model sits on `node-started`, not on `agent-usage`. It is a fact of
  the dispatch, it is fixed for the visit, and the engine already holds it.
- D-2: The model is one string per attempt. A workflow pins one model per
  state. The subagent models stay with `run-recording`.
- D-3: A value that the harness does not report stays absent, as `costUsd` does
  today. No null and no zero stand in for an unknown value.
- D-4: This is a new spec, not a change to `run-recording`. That spec is a draft
  with a wider scope and no idea gate yet.

## Open questions

- OQ-1: Should `darkf report` show the model per dispatch? Recommendation: yes.
  Without it the value sits in the journal and no report shows it.
- OQ-2: Should the OpenCode runner read the model from its stream instead of the
  workflow? Recommendation: no. The config holds the same string and needs no
  parsing.
- OQ-3: What happens when the config model and the stream model differ?
  Recommendation: record the config model, and leave a mismatch warning to a
  later spec.
