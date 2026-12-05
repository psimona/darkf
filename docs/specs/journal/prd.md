---
status: draft
---

# Journal PRD: a complete, typed record of every run

## Context

The journal of a run (`.darkf/run/<runId>/journal.jsonl`) is the one durable
record of what the engine did. Today it holds the node events and nothing
else. A reader (`darkf status`, `monitor`, `report`, a viewer, or a tool
outside darkf) must rebuild the identity of the run, the shape of the
workflow, and the boundaries of each visit from other files, or from the
workflow module itself.

This spec makes the journal complete. It opens with a run header, it names
every record by type, it holds the shape of the workflow, and it carries
heartbeats while a dispatch is open. A process that holds only the journal
can say what the run is, where it is, and how it ended.

## Goals

The journal alone holds every fact that describes a run.
Writing the journal never slows a run.

## Non-goals

- NG-1: Sending the journal anywhere. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payloads of the plan, spec, and usage records. `report-nodes`
  and `run-recording` own them.

## Requirements

### Records

- REQ-1 (Must): The journal of a run shall be a typed record stream. Every
  record shall carry a type. The types today shall be `run-header` and
  `node-event`. Later types shall carry plan submission, plan progress, spec
  registration, and usage. A reader shall ignore a record type it does not
  know, and shall read a record with no type as a node event.
- REQ-2 (Must): The journal shall open with a run header record that carries
  the run id, the start time, the worker pid, the message, the repository
  remote, and the workflow shape.
- REQ-3 (Must): The journal shall hold the workflow shape: start node, nodes
  with their nesting and type, and transitions by event.
- REQ-4 (Must): Each node event shall hold the values of its entry: node,
  enclosing nodes, state, times, attempt, session id, progress, limit wait,
  and crash reason.
- REQ-5 (Must): The engine shall write a heartbeat entry while a dispatch is
  open, at the interval that the workflow sets in seconds. The floor shall be
  1 second, the default 30, and the workflow shall not turn heartbeats off.
- REQ-6 (Must): A complete journal shall need no change to a workflow.
- REQ-7 (Must): The producer of a plan, spec, or usage record shall write its
  own typed journal record. The payload of each record shall belong to its
  producing spec (`report-nodes`, `plan-loop`, `run-recording`).
- REQ-8 (Must): Writing the journal shall never delay a run or change its
  outcome. A failed write of an optional record shall not fail the run.

### The kit

- REQ-9 (Must): The OSS package shall export, from one public kit entry, the
  journal record types, `parseJournal`, and the run fold. A consumer outside
  the repository shall need no other import path for them.
- REQ-10 (Must): The run fold shall give, from a journal alone, the visits
  and attempts of each node, the end of the run, and the waiting state.
  A re-emit of an open dispatch (a heartbeat, a usage-limit wait marker, a
  re-dispatch after a wait) shall refresh the visit and shall not open a new
  one.
- REQ-11 (Must): While the package is below 1.0, a change to an exported kit
  type shall raise the minor version, and a consumer shall pin the exact
  minor. From 1.0, a breaking change shall raise the major.
- REQ-12 (Must): `bun run check` shall fail when the exported kit surface
  changes and the package version does not.

## Cut-lines

- Retried-attempt failure entries: a separate spec, after a detailed pass on
  retry, re-entry, and restart semantics.
- Live streaming of agent messages and tool calls.
- The producers of plan, spec, and usage records (`report-nodes`, `plan-loop`,
  `run-recording`).
- Local run data retention: a future `darkf clean` command owns it.

## Decisions, assumptions, open questions

- D-1: The journal is the only source of run facts for a reader outside the
  engine. No reader loads the workflow module or reads a registry entry.
- D-2: Every record carries a type, and the run header comes first.
- D-3: Plan submission, plan progress, spec registration, and usage are their
  own record types beside the run header and the node events. The producer
  writes the record, and the payload belongs to the producing spec.
- D-4: darkf has no workflow version. The header holds no git data of the
  workflow.
- D-5: Heartbeats are always on (REQ-5). The default is 30 seconds, also while
  the engine waits for a usage limit.
- D-6: Usage arrives through the journal. Runners write per-visit and
  per-model totals into events. Nothing writes usage today.
- A-1: The journal carries no plan, plan progress, or spec today.
- D-7: The journal carries no connection field. A consumer decides which runs
  it sends, from its own state and its own configuration. The journal gives
  it the run header and the records, and nothing else.
- D-8: A consumer learns that a run exists from the CLI. Commands that start
  or inspect runs tell a running consumer the run root, as described in
  `journal-readers`. No index of run roots exists, and no consumer scans for runs.

## Changelog

- 2026-12-04: New spec, taken from `tracking`. The journal is a core feature
  of darkf: typed records, a header, the shape, heartbeats, and the kit
  access. Everything that sends a run on, connects a machine, or reports to a
  service left this repository. The old changelog is not carried over.
- 2026-12-05: OQ-1 and OQ-2 closed as D-7 and D-8.
