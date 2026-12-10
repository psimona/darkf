---
status: approved
research: false
appetite: large
---

# Journal as the authoritative record of a run

## Problem

A reader of a run (`darkf status`, `monitor`, `report`, a viewer, or a tool outside darkf) cannot describe the run from its journal alone. The journal holds node events and nothing else. The identity of the run, the shape of the workflow and the boundaries of each visit live in other files or in the workflow module.

The journal also holds the full output of each node inline. In the fynara-pms runs, node output is 2.77 MB of 16,322 events, and single lines reach 27 KB. The journal is too large to read as a timeline. Nodes cannot add artifacts or custom events to it. The files of a run sit in loose folders with no rule for which are history and which are working state. The owner cannot treat the journal as the authoritative history of the run.

## Goals

- G-1: The journal is a timeline index. It shows what happened and in which order, and every detail is a linked file.
- G-2: The journal alone shows the full execution of a run. The workflow source is retrievable from the git commit in the run header.
- G-3: A node can check in artifacts and emit custom events, so the record holds more than node events.
- G-4: The files of a run have one layout with three groups: the process, the record and the workspace.
- G-5: Prompts and skills teach agents and workflow authors how to store artifacts, so the practice holds without reading the engine code.

## Core elements

- E-1: The run header holds the run id, start time, pid, message, repository remote, the workflow shape, the git `commit` and `workflowDirty`.
  - Confirmed by: `head -1 .darkf/run/<runId>/record/journal.jsonl` shows the header. A failed start with no events still names the run and its first node.
- E-2: A node event holds no inline output. It holds the node, visit, attempt, state, times, the routing event and a reference to its handoff file. A reference has a path, a hash, a size and a media type.
  - Confirmed by: the journal of a run reads as a timeline in a pager, and every event line names a file that opens.
- E-3: Every leaf node has one handoff file per attempt `record/handoff/<step>-<node>.<attempt>.json` with `{event, output}`. An agent writes its own file as today. The engine writes the file of a script node. The step is zero-padded to 5 digits.
  - Confirmed by: after a run, `record/handoff/` has one file per leaf visit and the step numbers have no gaps.
- E-4: A node writes artifacts into its dispatch folder `record/artifacts/<step>-<node>.<attempt>/`. A script node uses a kit helper that copies a file in. At the end of the visit the engine computes the hash and size of each file and writes an `artifact` record.
  - Confirmed by: after a run, the artifact folder holds the file and its hash matches the `artifact` record in the journal.
- E-5: A node writes a custom event as a file `record/events/<step>-<node>.<attempt>/<n>-<kind>.json`. The file holds the data. At the end of the visit the engine writes a journal record with the kind and a reference, and stamps the node, visit, attempt and time.
  - Confirmed by: the custom event appears in the journal in order and names its node, visit and attempt, and its reference opens a file with the data.
- E-6: A run has three groups under `.darkf/run/<runId>/`:
  - `process/` holds `pid` and `log`.
  - `record/` holds `journal.jsonl`, `handoff/`, `agent-usage-metrics/`, `artifacts/` and `events/`.
  - `workspace/` holds the working files of the workflow.
  - `.darkf/` holds only `registry/` and `run/`.
  - Confirmed by: `ls .darkf .darkf/run/<runId>` shows exactly this tree.
- E-7: The process writes `process/pid` after the workflow module loads. It writes the file atomically with `pid`, `startedAt` and `bootId`. The file replaces `ready`, and its existence is the ready flag. The process writes `process/log` in foreground and detached runs. The log holds stdout and stderr, tagged `out` or `err`, with ANSI codes removed.
  - Confirmed by: `darkf start` returns only after `process/pid` exists. After `run` and after `start`, a `process/log` holds the output of the run.
- E-8: Each affected spec gets a reference to this idea that names the aspects it touches. `registry-lifecycle` is marked superseded for the `ready` file.
  - Confirmed by: each affected spec has a section that names this idea and the aspects it touches.
- E-9: The prompts and skills teach the best practice of artifact storage.
  - The prompt text that the runners give an agent names its handoff, artifacts and events folders. It says which files to check in (results that explain the run) and which to keep in `workspace/` (working state).
  - The skills that describe runs and workflows (`darkf-usage`, `darkf-writing-workflows`, `build-backend` and the `spec` workflow skills) describe the layout, the placement rule and the check-in practice.
  - Confirmed by: an agent that has only its prompt writes a file into its artifacts folder and the file appears in the journal. Each named skill describes the layout in plain words, and a reader of the skill can say where a node puts an artifact.

## Non-goals

- NG-1: Sending the journal anywhere. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payload contents of plan, spec and usage records. `report-nodes`, `plan-loop` and `run-recording` own them.
- NG-4: Live streaming of agent messages and tool calls.
- NG-5: Retention and cleanup of run data, and any cap on the disk size of a run. A future `darkf clean` command owns it.
- NG-6: Support for old runs. Old runs are not supported. There is no migration, no fallback to the old layout and no reading of inline output.
- NG-7: Failure entries of retried attempts. A separate spec owns them, after a pass on retry semantics.

## Existing behavior

This idea extends the `journal` spec (REQ-1 to REQ-12). It overrides three statements of that spec:
- `journal` REQ-1: a record with no type is no longer read as a node event.
- `journal` design success criterion: an old journal with no header no longer reads.
- `journal` D-4: the header now holds git data of the workflow (`commit` and `workflowDirty`).

Shipped specs that own related behavior:
- `agent-handoff`: the handoff contract and the path convention. This idea moves the file to `record/`, pads the step to 5 digits and extends the file to script nodes.
- `registry-lifecycle`: readiness-gated `running`, captured worker output and the boot id. The `process/pid` flag supersedes its `ready` file, and `process/log` supersedes `worker.log`.
- `detached-run-monitor`: `start`, `status`, `monitor`, the registry and the begin and end markers of the journal.
- `live-runtime`: the runtime view of `status` and `monitor`.
- `agent-liveness`: stall events. The runner reports and the engine owns the journal.
- `usage-limit-backoff` REQ-1 to REQ-5: wait events. A wait marker refreshes the visit and does not open a new one.
- `failed-terminal`: the failure-graded terminal and the `run_failure` node that reads the handoff.
- `output-validation`: output types and nudges. The engine validates output before it writes the reference.

Draft specs that touch the same area: `journal-readers`, `resume-from-journal`, `run-recording`, `report-nodes`, `plan-loop`, `stale-running-pointer` and `healthy-run-exit-status`.

## Platform principles

- The engine is the only writer of the journal. A node writes its own files (handoff, artifacts, events) in its dispatch folder, and the engine records their hashes at the end of the visit. A later change to a file is detectable by its hash. The engine does not prevent it.
- The journal alone shows the full execution of a run. The workflow source is retrievable from the git commit in the header. The header holds the workflow shape, so a reader needs no `workflow.ts` and no Mermaid file to draw the flow.
- Writing the record never delays a run and never changes its outcome (`journal` REQ-8). A rejected or failed optional record is dropped and marked.
- A file in `record/` does not change after it is written. Each reference carries a hash, so a change is detectable.
- The workflow owns `workspace/`. The engine does not read or edit it. A file reaches the record only when a node checks it in.
- Directory paths come from one place. The engine gives them to scripts and agent runners through the dispatch info. No code builds a run path by hand.
- The kit surface is versioned (`journal` REQ-11 and REQ-12).
- Every file written during a run is outside `.darkf/`, or inside `.darkf/run/<runId>/` and written through the kit APIs at an allowed place (`process/`, `record/` or `workspace/`). `.darkf/` holds nothing else than `registry/` and `run/`.
- Old runs are not supported (NG-6). The idea breaks the old layout for simplicity.

## Decisions

- D-1: The journal is a timeline index, and every detail is a linked file. The owner wants to understand event timelines from the journal and get details from linked resources.
- D-2: Artifacts are checked in by reference with path, hash, size and media type. The content stays in a file, so writing the journal stays cheap.
- D-3: A node writes its artifacts and custom events as files in its dispatch folder, and the engine records them in the journal at the end of the visit, also after a crash. The filesystem is the channel. An agent gets the folder paths in its prompt text, as it gets the handoff path today. A script gets them as a variable from the dispatch info. There is no function call, no inbox and no list of records in the node output.
- D-4: The engine always externalizes node output. There is no size threshold. Every event holds a reference.
- D-5: The handoff file is the home of node output. The engine writes it for script nodes. A new `output/` folder is rejected, because it would hold what the handoff file already holds.
- D-6: `usage/` is renamed `agent-usage-metrics/` for clarity.
- D-7: Artifacts go to `record/artifacts/<step>-<node>.<attempt>/` and events to `record/events/<step>-<node>.<attempt>/`. The node writes them. The engine hashes them at the end of the visit and writes the journal records. A late change is detectable by the hash. A killed engine leaves unreferenced files, and the journal is the authority.
- D-8: The run directory has three groups: `process/`, `record/` and `workspace/`. The names `work/` and `worker/` are rejected, because they differ by two letters. `runner/` is rejected, because agent and script runners already use the word.
- D-9: `process/` holds files of the OS process for both foreground and detached runs. The log is written in both modes, as a tee of stdout and stderr.
- D-10: The pid file is the ready flag. The process writes it after the module loads, so it proves readiness. It is never deleted, and the journal gives the end state.
- D-11: `.darkf/` holds only `registry/` and `run/`. Every file that a run writes goes inside its run directory, through the kit APIs, or outside `.darkf/`.
- D-12: The header holds the git `commit` and `workflowDirty`. A dirty run records that the commit alone does not hold the code that ran. The workflow source is not checked in.
- D-13: Old runs are not supported. There is no fallback.
- D-14: This idea extends the `journal` spec. Each affected spec gets a reference to this idea with the aspects it touches.
- D-15: The step counter gives a global order of leaf visits in a run. The journal line order is the authority for the order of records. The step ties a record to its files.
- D-16: A custom event always holds its data by reference. There is no inline data and no size threshold.
- D-17: The engine limits emitted records to 500 per visit and 10,000 per run. Past a limit the engine drops further records and writes one `records-truncated` marker with the number dropped. The limits are engine settings. The numbers are provisional and are tuned from real runs. The measured maximum is 2,967 events in one run.
- D-18: A checked-in file has a limit of 10 MB. The largest real file measured is 108 KB. There is no limit per run (NG-5).
- D-19: The source of a checked-in file has no path limit. The engine follows symlinks.
- D-20: The engine computes the hash and size of a checked-in file itself and never trusts values from the node. A missing file means the record is rejected.
- D-21: A rejected or dropped record never fails the run. The engine writes a `record-rejected` marker that names the reason (`journal` REQ-8).
- D-22: A resumed run continues the step counter from the highest step in its journal. Step numbers stay unique in a run directory, so a resume never overwrites a handoff file. The `resume-from-journal` spec owns the rest of resume.
- D-23: The attempt is part of every handoff and usage file name: `record/handoff/<step>-<node>.<attempt>.json` and `record/agent-usage-metrics/<step>-<node>.<attempt>.json`. A retry or a nudge no longer overwrites the output of an earlier attempt. The journal event of each attempt references its own file. How the journal records a failed attempt stays with NG-7.

## Open questions

none
