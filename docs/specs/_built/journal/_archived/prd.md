---
status: approved
related: [agent-handoff, registry-lifecycle, detached-run-monitor, live-runtime, agent-liveness, usage-limit-backoff, failed-terminal, output-validation, journal-readers, resume-from-journal, run-recording, report-nodes, plan-loop, stale-running-pointer, healthy-run-exit-status]
---

# PRD: Journal as the authoritative record of a run

## Context

A reader of a run cannot state the facts of the run from its journal alone. The readers are `darkf status`, `monitor`, `report`, a viewer and tools outside darkf. The journal holds node events and nothing else. The identity of the run and the shape of the workflow live in other files. The start and end of each visit live there too.

The journal also holds the full output of each node inline. In a consumer repo's runs, node output is 2.77 MB of 16,322 events. Single lines reach 27 KB. A person cannot read such a journal as a timeline.

Nodes cannot add artifacts or events to the journal. The files of a run sit in loose folders. No rule states which files are a record and which hold the state of the work. The owner cannot use the journal as the authoritative record of the run.

This spec extends the earlier draft of the journal PRD. It keeps the typed records, the heartbeat, the kit and the run fold. Those are REQ-12 to REQ-19, REQ-23 to REQ-31, REQ-35 to REQ-38 and REQ-40 to REQ-42. It changes three rules of that draft:

- The earlier REQ-1 read a record with no type as a node event. This spec removes that rule.
- The earlier design accepted an old journal with no header. This spec does not.
- In the earlier D-4, the header holds no git data. This spec adds `commit` and `workflowDirty`.

## Goals

- The journal is a timeline index. It shows what happened and in which order. Every detail is in a file that the journal names.
- The journal alone shows each step of a run. The git commit in the header gives the workflow source.
- A node can check in artifacts and write log lines. The files of a run have one layout.

## Non-goals

- NG-1: Sending the journal to other systems. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payload contents of plan, spec and usage records. `report-nodes`, `plan-loop` and `run-recording` own them.
- NG-4: Live streaming of agent messages and tool calls.
- NG-5: Retention and removal of run data, and any cap on the disk use of a run. A future `darkf clean` command owns them.
- NG-6: Support for old runs. There is no migration, no fallback to the old layout and no reading of inline output.
- NG-7: Failure entries of retried attempts. A separate spec owns them, after a pass on retry semantics.

## Requirements

### Reading a run from its journal

- REQ-1 (Must): When a run starts, the system shall write a first journal line, the `workflow-start` record, that holds the run id, start time, pid, message, repository remote, workflow shape, git `commit` and `workflowDirty`. Check: `head -1 .darkf/run/<runId>/record/journal.jsonl` shows the header.
- REQ-25 (Must): When a run fails before its first event, the journal shall still hold the header. The header names the run and its first node. Check: a run that fails at start has a journal with only the header. The header names the run and the first node.
- REQ-2 (Must): When a dispatch starts, the system shall write a `node-started` record. It holds the runner name, the runner kind and the session id. Check: every attempt has a `node-started` record.
- REQ-21 (Must): A leaf visit shall have one `handoff` record that names its handoff file. A reference holds a path, a hash, a byte count and a media type. A composite has no handoff record. Check: every leaf visit has a handoff record whose file opens, and a composite has none.

### Handoff, artifacts and log

- REQ-3 (Must): When a leaf node attempt ends, the system shall have one handoff file for it with `{event, output}`. Check: after a run, `record/handoff/` has one file per leaf attempt.
- REQ-32 (Must): The name of a handoff file shall be `<step>-<node>.<attempt>.json`, and the names shall keep the order of the steps. Check: the file names sort in the order of the steps.
- REQ-33 (Must): An agent node shall write its own handoff file. Check: the agent, not the system, creates the file of an agent node.
- REQ-34 (Must): The system shall write the handoff file of a script node. Check: after a run, a script node has a handoff file that the script did not write.
- REQ-4 (Must): When a node visit ends, the system shall record each file in `record/artifacts/<step>-<node>.<attempt>/` in one `artifacts` record for the visit. The record holds a reference for each file, with the hash and byte count that the system computes. Check: the artifact folder holds the file, and its hash matches the `artifacts` record.

### Layout of a run

- REQ-6 (Must): The system shall keep the files of a run in three groups under `.darkf/run/<runId>/`. `process/` holds `pid` and `log`. `record/` holds `journal.jsonl`, `handoff/`, `agent-usage-metrics/` and `artifacts/`. `workspace/` holds the working files of the workflow. `.darkf/` holds only `registry/` and `run/`. Check: `ls .darkf .darkf/run/<runId>` shows exactly this tree.
- REQ-7 (Must): When the workflow module has loaded, the system shall write `process/pid` in one atomic step with `pid`, `startedAt` and `bootId`. The file replaces `ready`, and the ready flag is that the file exists. Check: `darkf start` returns only after `process/pid` exists.
- REQ-8 (Must): While a run is in the foreground or detached, the system shall write `process/log` with stdout and stderr, tagged `out` or `err`, with ANSI codes removed. Check: after `run` and after `start`, `process/log` holds the output of the run.

### Related specs, prompts and skills

- REQ-9 (Must): The system shall give each spec that this spec changes a part that names this spec. The part lists the requirements that this spec changes. Check: each changed spec has such a part with a list.
- REQ-22 (Must): The system shall mark `registry-lifecycle` as superseded for the `ready` file and for `worker.log`. Check: `registry-lifecycle` states that `process/pid` replaces `ready` and that `process/log` replaces `worker.log`.
- REQ-10 (Should): The prompt that a runner gives an agent shall name its handoff folder and its artifacts folder. It shall state which files to check in (results that show what the run did) and which to keep in `workspace/` (working state). Check: an agent with only its prompt writes a file into its artifacts folder. The file appears in the journal.
- REQ-11 (Should): The skills `darkf-usage`, `darkf-writing-workflows`, `build-backend` and the `spec` workflow skills shall name the folders `process/`, `record/` and `workspace/`, state the placement rule and state where a node puts an artifact. Check: each skill file holds the three folder names and the artifact folder path.

### Typed records and heartbeats

- REQ-12 (Must): The system shall type every journal record from one closed registry that darkf owns. The types are `workflow-start`, `node-nudge`, `node-started`, `node-succeeded`, `node-failed`, `node-crashed`, `handoff`, `agent-usage`, `artifacts` and `log`. The markers are `heartbeat`, `record-rejected`, `records-truncated`, `wait-marker` and `run-end`. Only a release of darkf adds a type. Check: every line of a journal has a type of the registry, and a workflow writes no journal line.
- REQ-38 (Must): A script node shall write log lines through the kit log function. The function appends one `log` record to the journal. The tick holds the time of the call. The body holds the level and a message of at most 512 bytes. Check: three calls leave three `log` records with the time and the level of each call.
- REQ-37 (Must): Every journal record shall carry a tick: the time, the node path, the step and the attempt. The records of the run sit at the start node `[*]` with step 0. Check: every line has a tick, and the first line has the path `[*]`.
- REQ-23 (Must): A reader shall keep a record whose type it does not know, with its tick. It shall skip the body of that record. Check: a journal with a type that the reader does not know still reads, and the line names its node.
- REQ-13 (Must): While a dispatch is open, the system shall write a heartbeat record at the interval of the workflow. Check: a long visit shows heartbeat lines at that interval.
- REQ-26 (Must): The workflow shall set the heartbeat interval in seconds. The floor is 1 second and the default is 30. Check: an interval below 1 second runs as 1 second, and no interval runs as 30.
- REQ-27 (Must): A workflow shall not turn heartbeats off. Check: a workflow that sets no heartbeat still has heartbeat lines.
- REQ-14 (Must): The payload of a producer type belongs to the producing spec. The registry gains that type when the producing spec is complete. Check: the producing spec names its type, and the type is in the registry.
- REQ-15 (Must): No write of the record shall block a run for more than 15 seconds. The system shall stop a write that runs longer and let the run go on. Check: a write that takes more than 15 seconds ends, the run continues and a `record-rejected` marker names the timeout.
- REQ-24 (Must): The system shall drop a rejected or failed optional record and write a `record-rejected` marker with the reason. Check: a rejected record leaves a marker line that names the reason.

### The kit

- REQ-16 (Must): The OSS package shall export the journal record types, `parseJournal` and the run fold from one public kit entry. A consumer outside the repository needs no other import path. Check: code outside the repository imports them from the kit entry.
- REQ-17 (Must): The run fold shall give, from a journal alone, the visits and attempts of each node. Check: a fold of a journal names each visit and its attempts.
- REQ-30 (Must): The run fold shall give the end of the run from a journal alone. Check: a fold of a journal with an end names that end.
- REQ-31 (Must): The run fold shall give the waiting state from a journal alone. Check: a fold of a journal with a usage-limit wait reports that the run waits.
- REQ-28 (Must): A heartbeat shall refresh the open visit and shall not open a new one. Check: a fold of a journal with heartbeats shows one visit per dispatch.
- REQ-35 (Must): A usage-limit wait marker shall refresh the open visit and shall not open a new one. Check: a fold of a journal with a wait marker shows one visit per dispatch.
- REQ-36 (Must): A re-dispatch after a wait shall refresh the open visit and shall not open a new one. Check: a fold of a journal with a re-dispatch shows one visit per dispatch.
- REQ-18 (Must): While the package is below 1.0, a change to an exported kit type shall raise the minor version. Check: the minor version rises with each kit type change below 1.0.
- REQ-29 (Must): From 1.0, a breaking change to an exported kit type shall raise the major version. Check: the major version rises with each breaking kit type change from 1.0.
- REQ-19 (Must): `bun run check` shall fail when the exported kit surface changes and the package version does not. Check: a kit type change with no version change fails `bun run check`.

## Constraints

none

## Cut-lines

- Failure entries of retried attempts (NG-7).
- A `darkf clean` command and any run-size cap (NG-5).
- Tuning of the record limits of D-17 from measured runs.

## Decisions, assumptions, open questions

Mapping to shipped specs. Each owner keeps its behavior.

- D-1: `agent-handoff` owns the handoff contract and the path rule. This spec moves the file to `record/`, keeps the order of the steps and extends the file to script nodes. An agent node writes its own handoff file.
- D-2: `registry-lifecycle` owns readiness-gated `running`, saved worker output and the boot id. `process/pid` supersedes its `ready` file. `process/log` supersedes `worker.log`.
- D-3: `detached-run-monitor` owns `start`, `status`, `monitor`, the registry and the start and end markers of the journal. `live-runtime` owns the runtime view of `status` and `monitor`.
- D-4: `agent-liveness` owns stall events. The runner reports, and the engine owns the journal. `usage-limit-backoff` REQ-1 to REQ-5 own wait events. A wait marker refreshes the visit and does not open a new one.
- D-5: `failed-terminal` owns the failure-graded terminal and the `run_failure` node that reads the handoff. `output-validation` owns output types and nudges. The engine validates output before it writes the reference.
- D-6: `journal-readers`, `resume-from-journal`, `run-recording`, `report-nodes`, `plan-loop`, `stale-running-pointer` and `healthy-run-exit-status` are draft specs in the same area. Each keeps its own behavior.

Platform rules.

- D-7: Only the engine and the kit log function write the journal. The log function runs in the process of the engine. A node writes its own files in its dispatch folder. The engine records their hashes at the end of the visit. A later change to a file is detectable by its hash. The engine does not prevent it.
- D-8: The journal alone shows each step of a run. The header holds the workflow shape. A reader needs no `workflow.ts` and no Mermaid file to show the flow.
- D-9: A file in `record/` does not change after the writer ends it. Each reference carries a hash.
- D-10: The workflow owns `workspace/`. The engine does not read or edit it. A file reaches the record only when a node checks it in.
- D-11: Directory paths come from one location. The engine gives them to scripts and agent runners through the dispatch data. No code makes a run path by hand.
- D-12: A run writes every file outside `.darkf/`, or in `.darkf/run/<runId>/` at an allowed location through the kit APIs.

Decisions of the idea.

- D-13: The journal is a timeline index, and every detail is in a file that the journal names. The owner wants to read the timeline from the journal and get details from the files it names.
- D-14: A node checks in an artifact by reference with path, hash, byte count and media type. The content stays in a file, so the journal stays cheap to write.
- D-15: A node writes artifacts and log lines as files in its dispatch folder, through the kit functions. The engine records them at the end of the visit, also after a crash. An agent gets the folder paths in its prompt. A script gets them from the dispatch data. There is no function call and no record list in the node output.
- D-16: The engine always moves node output to a file. There is no threshold on byte count. Every event holds a reference.
- D-17: The engine limits emitted records to 500 per visit and 10,000 per run. Past a limit the engine discards more records and writes one `records-truncated` marker with the number discarded. The log function stops on its own at the same limits and appends the marker itself. The limits are engine settings. The numbers are provisional. The measured maximum is 2,967 events in one run.
- D-18: A checked-in file has a limit of 10 MB. The largest file measured is 108 KB. There is no limit per run (NG-5). The source of a checked-in file has no path limit, and the engine follows symlinks.
- D-20: A rejected record never fails the run. The engine writes a `record-rejected` marker that names the reason (REQ-24). A record that the engine discards past a limit gets the `records-truncated` marker of D-17 instead.
- D-21: The handoff file holds the output of a node. The engine writes it for script nodes. The design has no `output/` folder, because it would hold what the handoff file already holds.
- D-22: The folder `usage/` has the new name `agent-usage-metrics/` so that the name is clear.
- D-23: The three groups are `process/`, `record/` and `workspace/`. The design does not use the names `work/` and `worker/`, because the two names are too close. It does not use `runner/`, because agent and script runners already use that name.
- D-24: `process/` holds files of the OS process in both foreground and detached runs. The log is a tee of stdout and stderr.
- D-25: The pid file is the ready flag. The process writes it after the module loads, so it shows readiness. It is never removed. The journal gives the end state.
- D-26: The header holds the git `commit` and `workflowDirty`. A dirty run records that the commit alone does not hold the code that the run used. The workflow source is not checked in.
- D-27: The step counter gives an order for the whole run of leaf visits in a run. The journal line order is the authority for the order of records. The step joins a record to its files.
- D-28: A resumed run continues the step counter from the highest step in its journal. A resume never overwrites a handoff file. `resume-from-journal` owns the rest of resume.
- D-29: The attempt is part of every handoff and usage file name. A retry or a nudge no longer overwrites the output of an earlier attempt. The journal event of each attempt references its own file. NG-7 owns how the journal records a failed attempt.
- D-30: This spec extends the `journal` spec. Each changed spec gets a reference to this spec.
- D-31: A consumer pins the minor version of the package while it is below 1.0.

## Changelog

- 2026-12-09: The PRD covers the journal as the authoritative record of a run. It extends the earlier journal draft and keeps its kit requirements.
