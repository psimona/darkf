---
status: draft
related: [agent-handoff, registry-lifecycle, detached-run-monitor, live-runtime, agent-liveness, usage-limit-backoff, failed-terminal, output-validation, journal-readers, resume-from-journal, run-recording, report-nodes, plan-loop, stale-running-pointer, healthy-run-exit-status]
---

# PRD: Journal as the authoritative record of a run

## Context

A reader of a run cannot state the run from its journal alone. The journal
holds node events with their full output inline, so it is too large to read as
a timeline. A viewer needs the workflow module and loose files to state what
the run is and where it is. The files of a run sit in folders with no rule for
who writes what, when and where. The flow of the workflow comes from
`workflow.ts`, not from the data of the run.

This spec gives the journal one record format and the run folder one layout.
It gives each kind of file one writer. It puts the shape of the workflow in the
record, so a viewer draws the graph from the record. A process that holds only
the run folder can then state the run and draw its flow.

## Goals

- The journal is a timeline index of a run, and every detail sits in a file that the journal names.
- The run folder has one layout with one writer per file, and the format and the layout carry a version.
- The shape of the workflow sits in the record, so a reader draws the flow from the journal.

## Non-goals

- NG-1: The sending of the journal to another system. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payload of the plan, spec and usage records. Their producer specs own it.
- NG-4: Live streaming of agent messages and tool calls.
- NG-5: Retention, removal and any cap on the disk use of a run. A future `darkf clean` owns it.
- NG-6: Support for old runs. The old layout breaks, with no migration and no fallback.
- NG-7: Failure entries of retried attempts. A separate spec owns them.

## Requirements

### The record format

- REQ-1 (Must): The system shall write every journal line with a type from one
  closed registry. Only a release of darkf extends that registry. Check: every
  line holds a type of the registry, and a workflow writes no journal line.
- REQ-2 (Must): When a line has an unknown type, the system shall keep it as a
  bare envelope. It shall skip the body. Check: a fold of that journal still
  groups the line by node.
- REQ-3 (Must): Every journal line shall carry one envelope with a `type`, a
  `tick` and an optional `body`, where the tick holds the time, the node path,
  the step and the attempt. Check: every line carries a tick, and a fold shows
  the step and the attempt of each visit.
- REQ-4 (Must): Only the `workflow-start` record shall hold the run id and the
  format version. Check: `head -1` shows the run id and the format version, and
  no other line holds the run id.
- REQ-5 (Must): When a journal holds a format version that the reader does not
  know, the system shall still read it. It shall name each node. Check: a
  journal with a newer version folds, and it names each node.

### The visit

- REQ-6 (Must): Each visit shall have one `node-started` record and one
  terminal record of type `node-succeeded`, `node-failed` or `node-crashed`.
  Check: a fold of a journal shows one started record and one terminal record
  per visit.
- REQ-7 (Must): A `heartbeat` record shall carry the step count of the agent
  and the time since its last progress when a runner reports progress. The
  values stay absent when none reports them. Check: a heartbeat of an agent
  with progress holds both values, and a heartbeat of a script holds none.
- REQ-8 (Must): A heartbeat, a wait marker or a nudge shall refresh the open
  visit and open no new visit. Check: a fold of a journal with heartbeats shows
  one visit per dispatch.

### The shape and the graph

- REQ-9 (Must): When a run starts, the system shall write the shape of the
  workflow into the `workflow-start` record, with the start node, each node
  with its id, title, kind, parent and first child, and each transition with
  its event and target. Check: `head -1` shows the shape, and the shape holds no prompt, no
  script file, no model and no engine setting.
- REQ-10 (Must): The render path of the CLI shall draw the flow through
  `WorkflowShape`. The mapper maps the workflow definition to the shape, and
  the renderer draws from the shape. The command keeps its arguments, and the
  graph goes to the standard output. Check: the diagram renders through the
  shape, and no file of the graph sits in `.darkf/`.
- REQ-11 (Should): The kit shall export one function that draws the flow from
  `WorkflowShape` to Mermaid. Check: a tool outside darkf draws the graph from a
  journal through that function.

### The run folder

- REQ-12 (Must): The system shall hold only `registry/` and `run/` in
  `.darkf/`, and only `process/`, `record/` and `workspace/` in
  `.darkf/run/<runId>/`, where `process/` holds `pid` and `log`, `record/`
  holds `journal.jsonl`, `handoff/`, `agent-usage-metrics/` and `artifacts/`,
  and `registry/` holds one `<runId>.json` per run. Check: `ls -R .darkf/run`
  shows exactly this tree.
- REQ-13 (Must): When the workflow module has loaded, the system shall write
  `process/pid` in one atomic step with the pid, the start time and the boot
  id. Check: `darkf start` returns only after `process/pid` exists.
- REQ-14 (Must): While a run runs in the foreground or in a detached process,
  the system shall tee stdout and stderr into `process/log` and tag each line
  `out` or `err`. Check: after `darkf run` and after `darkf start`,
  `process/log` holds both tags.

### Handoff files and log lines

- REQ-15 (Must): Each leaf attempt shall have one handoff file in
  `record/handoff/` named `<step>-<node>.<attempt>.json` with the step at 5 digits, zero-padded,
  which an agent node writes and the system writes for a script node. Check: the folder holds one
  file per leaf attempt. The names sort by step, and a script node has a file
  that its script did not write.
- REQ-17 (Must): When a node checks in a file, the system shall copy it into
  `record/artifacts/<step>-<node>.<attempt>/`, and an `artifacts` record of the
  visit shall list its reference with the path, the hash, the byte count and
  the media type. Check: the file sits in the folder, and its hash matches its
  reference in the record.
- REQ-18 (Must): When a node calls the kit log function, the system shall
  append one `log` record with the time and the level of the call, and no other
  record takes its body from a node. Check: three calls leave three `log`
  records with the time and the level of each call.
- REQ-21 (Must): The system shall write one `handoff` record per leaf attempt
  that names the handoff file with the path, the hash, the byte count and the
  media type. A composite visit has no handoff record. Check: every leaf visit
  has a handoff record whose file opens, and a composite has none.
- REQ-22 (Must): When a run ends, the system shall write one `run-end` record
  with the outcome of the run. Check: every journal of a run with an end holds
  exactly one `run-end` record.
- REQ-23 (Must): The system shall write a journal record that names the reason
  for every file that it does not record. Check: a checked-in file past its
  limit leaves a record that names the reason.

### Reading a run after the fact

- REQ-19 (Must): From the run folder alone, the system shall state what the run
  is, where it is and how it ended. It shall draw the flow of the workflow.
  Check: the fold and the graph render with no `workflow.ts`, no registry entry
  and no other file.

### Related specs

- REQ-20 (Must): Each spec that this spec changes shall carry a part that names
  this spec and the parts that it changes. Check: each changed spec has such a
  part.

## Constraints

- CON-1: The journal is the only durable record of a run (`PHILOSOPHY.md:77`).
  This spec adds no second store, no index outside the run folder and no
  database.

## NFRs

- NFR-1 (Must): The system shall stop a journal write after 15 seconds, and the
  run shall go on with the same outcome. Check: a slow write leaves a
  `record-rejected` marker with `write-timeout`.
- NFR-2 (Must): A `log` message shall be at most 512 bytes, cut at a UTF-8
  boundary. A `log` record takes no part in the record limits of NFR-3.
- NFR-3 (Must): A visit shall hold at most 500 records of the engine, and a
  run shall hold at most 10,000. The lifecycle records never count: the system
  writes `workflow-start`, `node-nudge`, `node-started`, a terminal record and
  `run-end` even past a limit. Past a limit the system shall discard the rest
  in one order: heartbeats, agent-usage records, artifacts records, handoff
  records. It shall write one `records-truncated` marker with the
  number discarded.
- NFR-4 (Must): A checked-in file shall be at most 10 MB, because artifacts
  hold text files. Past the limit the system shall not check the file in and
  shall write a record that names the reason.

## Cut-lines

- Tuning of the record limits of NFR-3 from measured runs.
- The bodies of the `wait-marker` and `run-end` records stay empty in the
  registry, and their producer specs fill them (`usage-limit-backoff`,
  `detached-run-monitor`).
- A `darkf clean` command and any cap on the disk use of a run (NG-5).

## Decisions, assumptions, open questions

Mapping to other specs. Each owner keeps its behavior.

- D-1: `agent-handoff` owns the handoff contract and the path rule. This spec
  moves the file below `record/`, adds the attempt to its name and gives the
  file to script nodes. The contract does not change.
- D-2: `registry-lifecycle` owns readiness and the worker log. `process/pid`
  supersedes its `ready` file, and `process/log` supersedes its `worker.log`.
- D-3: `detached-run-monitor` owns `start`, `status`, `monitor` and the run
  registry, and `live-runtime` owns the runtime view of `status` and `monitor`.
  This spec changes the paths that both read.
- D-4: `agent-liveness` owns the stall events, and `usage-limit-backoff REQ-5`
  owns the wait in `status`. The bodies of `wait-marker` and `run-end` stay with
  their producer specs.
- D-5: `failed-terminal` owns the failure outcome, and `output-validation` owns
  the checks of the output. This spec records their verdicts in the terminal
  records.
- D-6: The earlier draft at `docs/specs/_built/journal/_archived` owns the typed
  records, the heartbeat, the kit exports and the run fold. This spec keeps
  them and changes their shape.
- D-7: The graph of a run comes from the shape. Today `renderActive` at
  `darkf/src/core/mermaid.ts:83` draws it from the workflow module, and the CLI
  writes `.darkf/last-run.mmd` at `darkf/src/cli/index.ts:657`. This spec makes
  that function read the shape.
- D-8: Each spec that this spec changes gains a part that names this spec and
  the parts that it changes. `registry-lifecycle` states that `process/pid`
  replaces `ready` and that `process/log` replaces `worker.log`.

Platform rules.

- D-9: Only the engine and the kit log function write the journal. The log
  function runs in the process of the engine, so a node never writes a journal
  line by hand.
- D-10: The journal alone shows each step of a run. The git commit in the
  header gives the source, and the shape gives the flow.
- D-11: A write of a record never blocks a run for more than 15 seconds and
  never changes its outcome. A rejected record leaves a marker.
- D-12: A file below `record/` does not change after its writer ends it. Each
  reference carries a hash. The engine does not prevent a change.
- D-13: The engine never reads `workspace/`. The workflow owns it.
- D-14: Directory paths come from the dispatch data, from one source. No code
  writes a run path by hand.
- D-15: A run writes every file outside `.darkf/`, in the run directory
  through the kit functions, or as the handoff file of an agent. Nothing else
  writes into `.darkf/`.
- D-16: The kit surface carries a version. A change to an exported type raises
  the package version.

The record format.

- D-17: The journal is a timeline index. A detail sits in a file that the
  journal names. The file has a path, a hash, a byte count and a media type.
- D-18: The engine always moves node output to a file. There is no threshold,
  no inline output and no summary.
- D-19: The registry is a closed set of names with a body table, not a plain
  string union. A policy set, such as which crash kinds get a nudge, stays in
  engine code and not in the format.
- D-20: The record type names carry the lifecycle. Bodies are flat and share
  the types `FileRef`, `OutcomeBody`, `WorkflowShape` and `CrashKind`.
- D-21: The tick carries the clock. There is no visit counter and no visit
  folder. The node path is unique, and the step counts the leaf visits.
- D-22: `process/pid` is the ready flag. The process writes it in one atomic
  step after the module loads. `process/log` is a tee of stdout and stderr in
  foreground and detached runs.
- D-23: The three folders are `process/`, `record/` and `workspace/`, one group
  for each kind of file.
- D-24: The attempt is part of every per-node file name. A resumed run
  continues the step counter.
- D-25: The log function appends the record directly to the journal, with a
  message of at most 512 bytes. It applies the record limits itself.
- D-26: The record limits are 500 per visit and 10,000 per run. The numbers are
  provisional.
- D-27: The `workflow-start` body holds `formatVersion`, one integer that names
  the record registry and the run layout. A breaking change to a body, a type
  name or a file location raises it. A change that adds a field or a type does
  not. A reader that finds a higher version still reads it.
- D-28: The kit exports a function from `WorkflowShape` to Mermaid, and `darkf
  render` uses it.

- D-29: Each file of a run has one writer: the engine, the kit log function,
  an agent for its own handoff file, or the workflow in `workspace/`. The rule
  holds for the design and the build. It is no requirement with a check, because
  the run folder shows no provenance. The hash in every reference keeps a
  change detectable.
- D-30: `darkf render` prints the graph to the standard output, and no run
  writes a graph file.

## Changelog

- 2026-12-10: The PRD states the record format, the run layout and the shape of
  the workflow.
