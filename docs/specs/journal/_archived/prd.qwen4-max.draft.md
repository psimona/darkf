---
status: draft
related: [agent-handoff, registry-lifecycle, detached-run-monitor, live-runtime, agent-liveness, usage-limit-backoff, failed-terminal, output-validation]
---

# PRD: Journal as the authoritative record of a run

## Context

A reader cannot state the facts of a run from the journal alone. The journal holds node events with their full output inline. It is too large to read as a timeline. A viewer needs the workflow module and loose files. They tell what the run is and where it is.

The files of a run sit in loose folders. No rule states who can write what, when and where. Today the flow comes from `workflow.ts`, not from the data of the run. The journal becomes the timeline index of the run. The run folder gets one layout with clear write rules.

## Goals

- The shape of the workflow is a first-level part of the format. The current pipeline can render the run from the shape.
- The journal is a timeline index of a run. Every detail sits in a file that the journal names. The run folder alone lets a reader state the facts of the run after it ends.
- The run directory has one clear layout with write rules. The record format and the layout can carry a version.

## Non-goals

- NG-1: Sending the journal to any other system. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payload of the plan, spec and usage records. Their producer specs own it.
- NG-4: Live streaming of agent messages and tool calls.
- NG-5: Retention, removal and any cap on the disk use of a run. A future `darkf clean` owns it.
- NG-6: Support for old runs. The old layout breaks, with no migration and no fallback.
- NG-7: Failure entries of retried attempts. A separate spec owns them.

## Requirements

### The record format

- REQ-1 (Must): The system shall type every journal line from one closed registry that darkf owns. Each record type has one body type. Only a release of darkf adds a type. A reader shall keep a line of unknown type as a bare envelope and skip its body. Check: every line of a journal has a type of the registry, and a workflow cannot write a journal line.
- REQ-2 (Must): The system shall write every journal line with one envelope: `type`, `tick` and an optional `body`. The tick holds the time, the node path, the step and the attempt. No other line holds the run id. The `workflow-start` record holds the run id and the format version in its body. Check: `head -1` shows the `workflow-start` record with the run id, and every line carries a tick.
- REQ-3 (Must): The system shall write the lifecycle records with flat bodies. The types are `workflow-start`, `node-nudge`, `node-started`, `node-succeeded`, `node-failed`, `node-crashed`, `heartbeat`, `wait-marker` and `run-end`. A heartbeat carries the progress of the agent. A heartbeat, a wait marker or a nudge shall refresh the open visit and open no new one. Check: a visit has one started record and one terminal record. A fold of a journal with heartbeats shows one visit per dispatch.

### The shape of the workflow

- REQ-4 (Must): The system shall hold the workflow shape as a named type, `WorkflowShape`. It holds the start node, every node with id, title, kind and nesting, and the transitions by event. It strips the content of `workflow.ts`. The run flow shall render from the shape, not from the workflow module. Check: a visual tool can render the flow from the shape alone. The `render` command of the CLI uses the kit renderer. It can render the flow from the shape of a journal header.

### The layout and the writers of a run

- REQ-5 (Must): The system shall keep the files of a run in one tree under `.darkf/run/<runId>/`. `process/` holds the `pid` file and the process `log`. `record/` holds `journal.jsonl`, `handoff/` and `artifacts/`. `workspace/` holds the working files of the workflow. `.darkf/` holds only `registry/` and `run/`. The tick of a record names the node, so no visit folder exists. Check: `ls -R .darkf/run/<runId>` shows exactly this tree.
- REQ-6 (Must): The system shall write the journal. No node shall write a journal line by hand. An agent shall write its own handoff file. A script shall check in artifacts through the kit helper. The workflow shall own `workspace/`, and the system never reads it. Nothing else shall write into `.darkf/`. Check: after a run, every file in the run folder comes from one of these writers.

### The node API

- REQ-7 (Must): The kit shall give a node two functions. The check-in helper shall copy a file into the artifacts folder, and the system shall hash it. The log function shall append a `log` record to the journal. The `log` record shall be the only record whose body a node fills. Check: three log calls leave three `log` records with the time and the level of each call. An artifact hash matches its record.

### Reading a run from its folder

- REQ-8 (Must): A process that holds only the run folder shall state what the run is and where it is. It shall state how the run ended and draw the flow of the workflow. Check: the fold and the flow render with no `workflow.ts`, no registry entry and no other file.

### The changed specs

- REQ-9 (Must): The system shall give each changed spec a part that names this spec and the parts it changes. The part shall mark `registry-lifecycle` as superseded for the ready file and the worker log. Check: each changed spec has such a part.

## NFRs

- NFR-1 (Must): A write of a record shall not block a run for more than 15 seconds. It shall not change the outcome of the run.
- NFR-2 (Must): A log message shall hold at most 512 bytes. The system shall cut it at a UTF-8 boundary. A crash message shall hold at most 512 bytes.
- NFR-3 (Must): The system shall keep at most 500 records per visit and 10,000 records per run.
- NFR-4 (Must): A checked-in file shall be at most 10 MB.

## Cut-lines

- Tuning of the record limits of NFR-3 from measured runs. The numbers are provisional.

## Decisions, assumptions, open questions

Mapping to other specs. Each owner keeps its behavior.

- D-1: The earlier `journal` draft owns the typed records, the heartbeat, the kit exports and the run fold. This spec keeps them and gives them a new shape.
- D-2: The `agent-handoff` spec owns the handoff contract and the path rule. This spec moves the file to `record/`, adds the attempt to the name and extends it to script nodes.
- D-3: The `registry-lifecycle` spec owns readiness and the worker log. The `pid` file supersedes the ready file.
- D-4: The `detached-run-monitor` spec owns `start`, `status`, `monitor` and the registry. The `live-runtime` spec owns their runtime view.
- D-5: The `agent-liveness` spec owns stall events. The `usage-limit-backoff` spec owns the wait markers.
- D-6: The `failed-terminal` spec owns the failure level. The `output-validation` spec owns the checks of the output.
- D-7: Today the current pipeline can render the run flow from the workflow module (`renderActive` in the CLI). This spec uses the shape instead.

Platform rules.

- D-8: Only the engine and the kit log function write the journal. The log function runs in the process of the engine. A node never writes a journal line by hand.
- D-9: The journal alone shows the run step by step. The git commit in the header gives the source, and the shape gives the flow.
- D-10: A write of a record never blocks the run past the limit of NFR-1. It never changes the outcome of the run. A rejected record leaves a marker.
- D-11: A file in `record/` does not change after its writer ends it. Each reference carries a hash. The engine does not prevent a change.
- D-12: The engine never reads `workspace/`.
- D-13: Directory paths come from the dispatch data, from one source. No code makes a run path by hand.
- D-14: A run writes every file outside `.darkf/`, or within the run directory through the kit functions.
- D-15: The kit surface carries a version. A change to an exported type raises the package version.

Decisions of the format and the layout.

- D-16: The journal is a timeline index. Details sit in named files, each with path, hash, byte count and media type.
- D-17: The engine always moves node output to a file. No threshold, no inline output, no summary.
- D-18: The registry is a closed `enum` with a body table, not a string union. Policy groups (the kinds the engine can nudge) stay in engine code, not in the format.
- D-19: The record types carry the lifecycle in their names. Bodies are flat and compose shared types: `FileRef`, `OutcomeBody`, `WorkflowShape`, `CrashKind`.
- D-20: The tick carries the clock. No visit counter exists. The path is unique, and the step counts leaf visits.
- D-21: The pid file is the ready flag. The system writes it in one step after the module loads, with pid, start time and boot id. The process log is a tee of stdout and stderr in both foreground and detached runs.
- D-22: The three folders are `process/`, `record/` and `workspace/`.
- D-23: The attempt is part of every per-node file name. A resumed run continues the step counter.
- D-24: The log function appends the record directly to the journal. It applies the record limits itself.
- D-25: The run flow comes from the shape. The renderer reads the shape of the `workflow-start` record.
- D-26: The engine limits records per visit and per run. The numbers are provisional.
- D-27: The `workflow-start` body holds `formatVersion`, one integer that names the record registry and the run layout. A breaking change to a body, a type name or a file location raises it. A change that only adds does not. The `parseJournal` function returns the version. A reader that sees a higher version still reads and can flag it.
- D-28: The kit exports the renderer from `WorkflowShape` to a visual form, and the `render` command of the CLI uses it.
- D-29: The usage of an agent attempt sits in an `agent-usage` record in the journal. It holds input tokens, output tokens, cached input tokens and an optional dollar price. There is no usage file. The runner reports the usage, and the engine writes the record when the run moves on from the node.
- D-30: A checked-in file has a limit, because artifacts hold plain files. Past the limit the check-in writes no record for the file, and a journal record names the reason.

## Changelog

- 2026-12-10: The PRD covers the journal as the authoritative record of a run.
