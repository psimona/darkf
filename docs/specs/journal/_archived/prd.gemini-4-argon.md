---
status: draft
related: [agent-handoff, registry-lifecycle, detached-run-monitor, live-runtime, agent-liveness, usage-limit-backoff, failed-terminal, output-validation]
---

# PRD: Journal as the authoritative record of a run

## Context

A reader of a run cannot show what happened from the journal alone. The journal holds node events with their full output inline, so it is too large to read as a timeline. A viewer needs the workflow module and loose files to tell what the run is and where it is.

The files of a run sit in folders with no rule for who can write what, when and where. The flow of the workflow comes from `workflow.ts`, not from the data of the run.

## Goals

- The canonical shape of the workflow is a first-level type, and the diagram pipeline uses it.
- The journal is a versioned timeline index of a run. Every detail sits in a file that the journal names.
- The run directory has one clear layout with writer rules. The run folder alone gives a full analysis of the run after the fact.

## Non-goals

- NG-1: Sending the journal to another server or system. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payload of the plan, spec and usage records. Their producer specs own it.
- NG-4: Live streaming of agent messages and tool calls.
- NG-5: Retention, removal of old files and any cap on the disk use of a run. A future `darkf clean` owns it.
- NG-6: Support for old runs. The old layout breaks, with no migration and no fallback.
- NG-7: Failure entries of retried attempts. A separate spec owns them.

## Requirements

### Record registry and envelope

- **REQ-1** (Must): When the system writes a journal line, the system shall use a record type from a closed `RecordType` registry with one body type per record. Check: every line of a journal has a type of the registry, and a workflow cannot write a journal line.
- **REQ-10** (Must): When a reader parses a journal line with an unknown record type, the system shall keep the line as a raw envelope and skip its body. Check: a reader parses a journal that contains an unknown record type without an error and returns the raw envelope.
- **REQ-2** (Must): The system shall write every journal line in one envelope with `type`, `tick` (time, node path, step, attempt) and optional `body`, where only the `workflow-start` record in line 1 holds the run id and `formatVersion` in its body. Check: `head -1` shows the `workflow-start` record with the run id, and every line carries a tick.
- **REQ-3** (Must): The system shall record lifecycle events with flat bodies (`workflow-start`, `node-nudge`, `node-started`, `node-succeeded`, `node-failed`, `node-crashed`, `heartbeat`, `wait-marker`, `run-end`), where `heartbeat` carries the progress of the agent and a `heartbeat`, `wait-marker` or `node-nudge` record refreshes the open visit and opens no new visit, and the engine writes the `run-end` record with the outcome of the run when the run ends. Check: a visit has one started record and one terminal record, and a fold of a journal with heartbeats shows one visit per dispatch.

### Workflow shape and diagram

- **REQ-4** (Must): When a run starts, the system shall record a `WorkflowShape` in `workflow-start` with the start node, every node with id, title, kind and nesting, and the transitions by event without the content of `workflow.ts`. A composite holds its first child. Check: a visualizer draws the flow from the shape in `workflow-start` alone.
- **REQ-11** (Must): The render path of the CLI shall draw through `WorkflowShape`. The mapper maps the workflow definition to the shape, and the kit renderer draws from the shape. The command keeps its arguments, and the graph goes to the standard output. Check: the diagram renders through the shape, and no graph file sits in `.darkf/`.

### Run layout and writer rules

- **REQ-5** (Must): The system shall store `.darkf/` with only `registry/<runId>.json` and `run/<runId>/`, and each run directory shall contain only `process/` (`pid`, `log`), `record/` (`journal.jsonl`, `handoff/`, `artifacts/`) and `workspace/`, with no visit folder. Check: `ls -R .darkf/run/<runId>` shows this exact tree.
- **REQ-7** (Must): When a node checks in an artifact file through the check-in helper, the system shall copy the file into `record/artifacts/`, hash it, and write an `artifacts` record with its `FileRef` to the journal. Check: an artifact hash in `record/artifacts/` matches the `FileRef` in its `artifacts` record, and a review of the write calls in the code shows only the check-in helper writes to `record/artifacts/`.
- **REQ-14** (Must): When a node logs a message, the system shall append a `log` record with the call time, level and message to the journal. Check: three log calls leave three `log` records with the time and the level of each call.
- **REQ-15** (Must): When a node writes a handoff file, the system shall write a `handoff` record with a `FileRef` to the file in `record/handoff/` to the journal. Check: each handoff file in `record/handoff/` has a matching `handoff` record with its `FileRef` in the journal.
- **REQ-16** (Must): When the run advances on from an agent node, the system shall write one `agent-usage` record per attempt. The body holds the input tokens, the output tokens, the cached input tokens when the harness reports them, and the dollar cost when the harness reports one. There is no usage file. Check: three agent attempts leave three `agent-usage` records, and a fold can sum the tokens of a run.
- **REQ-17** (Must): The system shall write a journal record that names the reason for every file that it does not record. Check: a checked-in file past its limit leaves a record that names the reason.

### Run analysis and spec changes

- **REQ-8** (Must): From the run folder alone, without `workflow.ts` or a run registry entry, the system shall fold the run state to report what the run is, where it is and how it ended, and shall render the flow diagram of the workflow. Check: the fold and the diagram render with no `workflow.ts`, no registry entry and no other file.
- **REQ-9** (Must): For each changed spec (`agent-handoff`, `registry-lifecycle`, `detached-run-monitor`, `live-runtime`, `agent-liveness`, `usage-limit-backoff`, `failed-terminal`, `output-validation`), the system shall hold a part that names `journal` and the rules that `journal` changes or supersedes. Check: each changed spec has such a part.

## NFRs

- NFR-1 (Must): The system shall stop a journal write after 15 seconds, and the
  run shall go on with the same outcome. Check: a slow write leaves a
  `record-rejected` marker with `write-timeout`.
- NFR-2 (Must): A `log` message shall be at most 512 bytes, cut at a UTF-8
  boundary. A `log` record takes no part in the record limits of NFR-3.
- NFR-3 (Must): A visit shall hold at most 500 records of the engine, and a
  run shall hold at most 10,000. The lifecycle records never count, and the
  system writes them even past a limit. Past a limit the system shall discard
  the rest in one order: heartbeats, agent-usage records, artifacts records,
  handoff records. It shall write one `records-truncated` marker with the
  number discarded.
- NFR-4 (Must): A checked-in file shall be at most 10 MB, because artifacts
  hold text files. Past the limit the system shall not check the file in.
  It shall write a journal record that names the reason.

## Decisions, assumptions, open questions

- D-1: The journal is a timeline index. Details sit in files that the journal names, each with path, hash, byte count and media type.
- D-2: Node output stays in external files. The journal holds no threshold, no inline output and no summary.
- D-3: The registry is a `RecordType` table with a body table, not a string union. Policy sets of kinds that can nudge stay in engine code, not in the format.
- D-4: The record types carry the lifecycle in their names. Bodies are flat and compose shared types: `FileRef`, `OutcomeBody`, `WorkflowShape` and `CrashKind`.
- D-5: The tick carries the clock. No visit counter exists. The path is unique and the step counter counts leaf visits.
- D-6: The pid file is the ready flag. The system writes it in one step after the module loads, with pid, start time and boot id. The process log is a copy of stdout and stderr in both foreground and detached runs.
- D-7: The three folders in a run directory are `process/`, `record/` and `workspace/`.
- D-8: The attempt is part of every file name for a node. A resumed run continues the step counter.
- D-9: The log function appends the record to the journal, with a message of at most 512 bytes. It checks the record limits itself.
- D-10: The shape renders the diagram of the run. The renderer reads the shape of the `workflow-start` record.
- D-11: The engine limits records to 500 per visit and 10,000 per run. These numbers can change later.
- D-12: The `workflow-start` body holds `formatVersion`, one integer that names the record registry and the run layout. A breaking change to a body, a type name or a file location raises it, and a new optional field or type does not. `parseJournal` returns the version, and a reader that finds a higher version still reads and can print a notice.
- D-13: The kit exports the renderer from `WorkflowShape` to a diagram format, and the diagram command of the CLI uses it.
- D-14: Only the engine and the kit log function write the journal. The log function runs in the process of the engine, and a node never writes a journal line by hand.
- D-15: The journal alone shows what happened in a run. The git commit in the run header gives the source, and the shape gives the flow.
- D-16: A write of a record never blocks a run for more than 15 seconds and never changes its outcome. A rejected record leaves a marker.
- D-17: A file in `record/` does not change after its writer ends it, and each reference carries a hash. The engine does not prevent a change.
- D-18: The engine never reads `workspace/`.
- D-19: Directory paths come from the dispatch data, from one source. No code makes a run path by hand.
- D-20: Every file of a run is outside `.darkf/`, or in the run directory and written through the kit functions.
- D-21: The kit surface has a version. A change to an exported type raises the package version.
- D-22: `agent-handoff` owns the handoff contract and the path rule. This spec moves the handoff file into `record/handoff/`, adds the attempt to the file name with the step at 5 digits, zero-padded, and extends the rule to script nodes.
- D-23: `registry-lifecycle` owns readiness and the worker log. In this spec, `process/pid` supersedes the ready file and `process/log` supersedes `worker.log`.
- D-24: `detached-run-monitor` owns `start`, `status`, `monitor`, the run registry and the `run-end` payload. `live-runtime` owns their runtime view and heartbeats.
- D-25: `agent-liveness` owns stall events and progress fields on heartbeats. `usage-limit-backoff` REQ-2 and REQ-5 own the wait markers and the `wait-marker` payload.
- D-26: `failed-terminal` owns the failure terminal and the `[-]` sentinel. `output-validation` owns the checks of the output.
- D-27: The CLI diagram pipeline draws through `WorkflowShape`. The mapper maps the workflow definition to the shape, and the kit renderer draws from it. The command keeps its arguments, and the graph goes to the standard output.

## Changelog

- 2026-12-10: Added requirements, non-goals and decisions for the journal and the run layout.
