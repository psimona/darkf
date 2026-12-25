---
title: Journal
description: The one durable, authoritative record of a run.
---

Every run writes an unconditional, append-only JSONL journal to
`.darkf/run/<runId>/record/journal.jsonl`. One line per record, in run
order, and every line is a typed record of the closed `RecordType`
registry (docs/specs/_built/journal). The dispatch loop records the lifecycle
of every node visit: the dispatch opening, its heartbeats, its nudge
re-entries and usage-limit waits, and one terminal record —
`node-succeeded`, `node-failed` or `node-crashed` — that closes the
visit. A `node-nudge` body carries the reason kind and, when the reason
has text, that text, so the journal says what failed. The run itself
ends with a `run-end` record carrying the outcome.

Each line is one envelope — `type`, `tick` and an optional `body`:

```ts
interface JournalRecord {
  type: RecordType;      // the closed registry: the strings on disk
  tick: WorkflowTick;    // { at, path, step, attempt }
  body?: Body;           // one flat body type per record
}
```

| Field | What it is |
|---|---|
| `type` | A record type of the registry — `node-started`, `heartbeat`, `wait-marker`, `node-succeeded`, `node-failed`, `node-crashed`, `run-end`, and the rest. |
| `tick` | Where and when: epoch milliseconds, the node path (enclosing composites, leaf last), the leaf visit counter, and the attempt inside the visit. |
| `body` | Flat and one type per record. A heartbeat carries the agent's progress; a terminal record carries the routing event or the crash kind; `run-end` carries the outcome. Node output is not in the journal — details sit in files the journal names. |

A visit holds one `node-started` record and one terminal record. The
`node-started` body of an agent dispatch carries its effective model —
the state's own pin, else the workflow default; a script dispatch's
body carries no `model`. A
`heartbeat`, `node-nudge` or `wait-marker` record refreshes the open
visit and never opens one, so a fold of the journal shows one visit per
dispatch. A run always ends with `run-end` — `succeeded`, `failed` or
`crashed` — wherever it ends: after the last visit closed, or from a
run-level guard before any dispatch. The engine writes every line, and
a workflow cannot write one.

This is why darkf's CLI commands — `status`, `monitor`, `report` — all
read the journal directly, rather than querying a live process. `darkf
status` classifies a run as `succeeded`, `crashed`, `orphaned` (the
worker PID is gone and the journal has no terminal record), or
`running`, purely from the journal plus a liveness check on the
recorded PID. Nothing comes from in-memory state of its own.

```sh
bunx darkf status
```

```
run: 7e1c9b2a-...
root: /path/to/your/project
state: succeeded
visits: {"Write":1,"Test":1,"Review":1}
runtime: 4.2s
login: none
daemon: not running (no login)
reporting: unknown (no login)
```

The digest comes from the journal. The reporting block beneath it comes
from the daemon.

A detached run (`darkf start`) and an in-process run (`darkf run`)
write the exact same journal shape. The only difference is whether the
caller blocks on it. See [Run detached and monitor it](../../guides/run-detached-and-monitor/).

## What's automatic, and what you'd still add

Nothing is needed from a workflow author. The journal isn't a feature
you opt into. Every run writes one, unconditionally, whether or not
anything ever reads it back. There's no flag that turns it off, and no
per-state configuration that changes what gets logged.

darkf writes these to it without being asked:

- Every lifecycle record of every leaf dispatch, at every depth: the
  `node-started` that opens the visit, one terminal record that closes
  it, and the `node-nudge` re-entries inside it.
- A **heartbeat** every 30 seconds for any open dispatch, carrying the
  agent's step count and idle time (REQ-3). This is what lets `darkf
  status` tell "still working" apart from "silently stuck," without
  asking the worker process anything.
- A **wait-marker** for every usage-limit wait, carrying the probe
  count, the next attempt time and the total waited time.
- One **`run-end`** record with the outcome of the run, when the run
  ends.

The journal is deliberately not a queryable database. Reading it back
for anything beyond what `status`/`monitor`/`report` already show —
say, a dashboard of every `Classify` outcome across a run — means
writing that read yourself. `parseJournal` from `@psimona/darkf/src/core/index.ts` is the
function to start from; it's the same one those commands use
internally. It hands back each line as a typed record, and a line
whose record type it does not know as a raw envelope (REQ-10 of
docs/specs/_built/journal). `foldRun` folds the parsed records into the state
of the run — what it is, where it is and how it ended.
