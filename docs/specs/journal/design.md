---
status: draft
---

# Journal design: a complete, typed record of every run

Implements `prd.md`. The journal is the one durable record of a run, and this
design makes it complete without a change to any workflow.

## Need

A reader outside the engine (a status command, a viewer, a tool) must be able
to describe a run from `journal.jsonl` alone: what it is, where it is, and how
it ended (D-1). Today the identity of the run and the shape of the workflow
live elsewhere, and the visit boundaries are guesses from the event order.

## Success Criteria

- A process that holds only `journal.jsonl` can name the run, show its
  workflow shape, and say which node it is in (REQ-2, REQ-3, REQ-4).
- A header-only journal is a failed start that still describes itself: the
  shape, the first node, and the dead pid are in the header.
- Visits and attempts follow from the journal alone, and a heartbeat never
  opens a visit (REQ-10).
- Execution is identical with and without a consumer (REQ-8).
- An old journal, with no header and no types, still reads (REQ-1).

## Domain Types

darkf-core owns:

- **Journal record**: every line of the journal is a `JournalRecord` with a
  `type`. The types today are `run-header` and `node-event`. Later types carry
  plan submission, plan progress, spec registration, and usage. `RunHeader`
  has `type: "run-header"`. `JournalNodeEvent` has `type: "node-event"` and
  the fields of `NodeEvent`. Old journals have no `type`, and the reader treats
  each such record as a node event.
- **Workflow shape** (moved to darkf-core): start node, nodes with nesting and
  type, and transitions by event. A pure mapping from `WorkflowDef`:
  `on` becomes `{event, target}`, `next` becomes `{target}`, a composite
  carries `initial`, and its children carry `parent`. The sentinels `[*]` and
  `[-]` stay as they are. A composite owns no routing, so its transitions stay
  empty.
- **Run header** (new): the first record. `runId`, `startedAt`, `pid`,
  `message`, `repositoryRemote`, and `workflow` (the shape).

The kit of the OSS package exports:

- **Journal access**: `parseJournal`, which returns `{ header, events, records
  }`, the record types, and the run fold. `parseEventLog` returns only the node
  events, so every existing consumer keeps its stream.

## Core Logic

### The run header

The CLI writes the header before the first event of the worker:

- `runCmd` writes it with `pid: process.pid`. `startCmd` writes it with the
  worker pid. The write happens at the same moment as the registry entry.
- The shape comes from the loaded `WorkflowDef` through the mapping in
  darkf-core. The remote comes from `git remote get-url origin`, with
  credentials stripped.
- The engine changes nothing. The CLI creates the file with the header as its
  first line, and the logger of the worker appends `node-event` records.

### The run fold

The fold reads the records and gives each node its visits and attempts, the
end of the run, and the waiting flag.

- The `[*]` start marker opens the fold. The `[*]` end marker ends the run as
  succeeded. `[-]` ends it as failed. Every `crashed` event ends it as crashed.
- A `running` event with attempt 1 opens the next visit. A re-emit of the open
  dispatch is a refresh and not a visit: engine heartbeats, usage-limit wait
  markers, and re-dispatches after a wait repeat the same state and attempt.
  Retries keep their visit. A cycle back to a closed node opens the next one.
- The run is waiting while the last running entry carried a usage-limit wait
  (`limitBackoff`).
- A crash outside any dispatch has attempt 0. It rides only the end of the
  run, and no node entry holds it.
- `crashReason` is the `CrashReason` union of the engine. A consumer decides
  how to flatten it.

### Heartbeats

The engine writes a heartbeat while a dispatch is open, at the interval that
the workflow sets in seconds (`heartbeatSeconds`, floor 1, default 30, no off
switch). It is a breaking change of the workflow type and is recorded as one.

### Other records

Plan submission, plan progress, spec registration, and usage ride the journal
as their own record types. `report-nodes` writes the plan and spec records,
and the runners write usage. The payload of each belongs to its producing
spec, and a reader ignores a type it does not know.

## Storage

The run writes `.darkf/run/<runId>/journal.jsonl`. No consumer writes into the
run folder (a consumer keeps its own state elsewhere).

## Failure Behavior

The journal write of the engine is unchanged, so a run never waits on a
consumer (REQ-8). A header-only journal is a failed start.

## Delivery order

1. The run header: `workflowShape` moves to darkf-core, the CLI writes the
   header in `runCmd` and `startCmd`, and `parseJournal` reads each record by
   `type`. `parseEventLog` keeps returning node events. Every journal consumer
   re-tests against a journal with a header.
2. The kit entry (REQ-9 to 12): export the record types, `parseJournal`, and
   the run fold from one public entry. Add the surface check, and release a
   version that carries them. An outside consumer waits on this release (the
   published 0.9.0 exports none of the journal types).
3. The engine heartbeat change of REQ-5.
4. Tests: the fold (visits, attempts, refreshes, end, waiting), how every
   journal consumer handles the header, and an old journal without types.

## Assumptions and dependencies

- The engine keeps emitting the full event stream, with heartbeats always on
  after REQ-5. A reader works against the current millisecond-based engine
  until that change lands.
- The run header replaces the registry entry as the source for an outside
  consumer. The registry keeps its role for `status` and `monitor`.
