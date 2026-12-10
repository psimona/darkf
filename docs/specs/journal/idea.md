---
status: approved
research: false
appetite: large
---

# Journal as the authoritative record of a run

## Problem

A reader of a run cannot describe it from the journal alone. The journal holds node events with their full output inline, so it is too large to read as a timeline, and a viewer needs the workflow module and loose files to say what the run is and where it is. The files of a run sit in folders with no rule for who may write what, when and where. The flow of the workflow is drawn from `workflow.ts`, not from the data of the run.

## Goals

First-level goal:

- G-1: The canonical shape of the workflow is a first-level concept, and it feeds the current visualization pipeline.

Overarching goals for the journal and the run directory:

- G-2: The journal is a timeline index of a run. Every detail sits in a file that the journal names.
- G-3: The run directory has one clear layout, with rules for who can write what, when and where.
- G-4: The record format and the layout can be versioned.
- G-5: The run folder alone allows a standalone analysis of the run after the fact.

## Core elements

- E-1: A closed record registry. darkf owns the set of record types as an enum, with one body type per record. Only a release of darkf adds a type. A reader keeps a line with an unknown type as a bare envelope and skips its body.
  - Confirmed by: every line of a journal has a type of the registry, and a workflow cannot write a journal line.

  ```ts
  // 1. The envelope: the metadata that every line carries

  interface WorkflowTick {                   // new: the clock and the place in the workflow
    at: number;                              // epoch milliseconds
    path: string[];                          // enclosing composites and the node; unique
    step: number;                            // leaf visits in the run; 0 at the start
    attempt: number;                         // retries and nudges inside the visit; 0 at the start
  }

  // One envelope for every line. The discriminant is `type` (REQ-12).
  interface JournalRecord<T extends RecordType = RecordType, B = undefined> {   // new
    type: T;
    tick: WorkflowTick;                      // records of the run sit at the node `[*]`
    body?: B;                                // absent for the reserved types
  }

  // 2. The body types: what each record type adds

  interface WorkflowStartBody {              // new; holds the identity of the run and inlines the source
    runId: string;
    pid: number;
    message?: string;
    repositoryRemote?: string;
    source: { commit?: string; dirty: boolean };
    shape: WorkflowShape;                    // the shape of the workflow (REQ-41)
  }
  interface NodeStartedBody {               // new: a dispatch starts
    runner?: string;
    runnerKind?: AgentRunnerKind;
    agentSessionId?: string;
  }
  interface NodeNudgeBody {                 // new: the engine re-enters the attempt with a nudge
    reason: CrashKind;                      // the kind that triggered the nudge; the engine owns which kinds it nudges
  }
  interface OutcomeBody {                   // new: a visit reached a verdict; shared by two types
    event?: string;                         // the routing event
    agentSessionId?: string;
  }
  interface NodeCrashedBody {               // new
    reason: CrashKind;
    text?: string;                          // for the kinds that carry text, at most 512 bytes
  }
  interface HeartbeatBody {                 // new: the progress of the agent
    agentStepCount?: number;                // from the event stream of the runner
    agentIdleMs?: number;                   // ms since the last progress of the agent
  }
  interface HandoffBody { file: FileRef }                                   // new
  interface AgentUsageBody { file: FileRef }                                // new
  interface ArtifactsBody { files: FileRef[] }                              // new
  interface LogBody {                       // new: a line of the log of a node
    level: "debug" | "info" | "warn" | "error";
    message: string;                        // at most 512 bytes, cut at a `UTF-8` boundary
  }
  interface RecordRejectedBody { reason: RejectReason; path?: string }      // new

  // 3. Shared types that bodies compose

  interface FileRef {                        // new
    path: string;                            // relative to `.darkf/run/<runId>/`
    sha256: string;
    bytes: number;
    mediaType: string;
  }

  export enum CrashKind {                    // the closed set of the reasons of the engine
    RunnerError        = "runner-error",
    UsageLimit         = "usage-limit",
    Timeout            = "timeout",
    HandoffMissing     = "handoff-missing",
    HandoffUnparseable = "handoff-unparseable",
    MalformedResult    = "malformed-result",
    ValidationFailed   = "validation-failed",
    NoTransition       = "no-transition",
    UnresolvedTarget   = "unresolved-target",
    DuplicateId        = "duplicate-id",
    MaxSteps           = "max-steps",
    CycleLimit         = "cycle-limit",
    InvalidWorkflow    = "invalid-workflow",
  }
  type RejectReason = "write-timeout" | "file-missing" | "file-too-large" | "invalid-record";

  // The shape of a workflow: nodes, nesting and transitions by event. It strips
  // the content of `workflow.ts`: no prompts, no script files, no models and no
  // engine settings. A visualizer draws the flow from it alone, in Mermaid or
  // another language (REQ-41).
  interface WorkflowShape {
    start: string;                           // the id of the first node
    nodes: ShapeNode[];
  }
  interface ShapeNode {
    id: string;
    title: string;                           // the tile of a visualizer; the id when the def names none
    kind: "agent" | "script" | "composite";
    parent?: string;                         // the enclosing composite
    initial?: string;                        // composite only: the first child
    transitions: ShapeTransition[];          // empty for a composite: it owns no routing
  }
  interface ShapeTransition {
    event?: string;                          // the label of the edge; absent for a `next` edge
    target: string;                          // a node id, or a sentinel: `[*]` done, `[-]` failed
  }

  // 4. The registry: the closed set of types (REQ-12)

  // Only a release of darkf adds a member. The values are the strings on disk,
  // so a line stays readable without the code, and the declaration order never
  // changes what an older file means.
  export enum RecordType {
    WorkflowStart     = "workflow-start",
    NodeNudge         = "node-nudge",
    NodeStarted       = "node-started",
    NodeSucceeded     = "node-succeeded",
    NodeFailed        = "node-failed",
    NodeCrashed       = "node-crashed",
    Handoff           = "handoff",
    AgentUsage        = "agent-usage",
    Artifacts         = "artifacts",
    Log               = "log",
    Heartbeat         = "heartbeat",
    RecordRejected    = "record-rejected",
    WaitMarker        = "wait-marker",    // payload owned by `usage-limit-backoff`
    RunEnd            = "run-end",        // payload owned by `detached-run-monitor`
  }

  // One table: each type and the body it carries. `undefined` is a reserved
  // body; darkf fills it when it builds the owning spec.
  interface BodyFor {
    [RecordType.WorkflowStart]: WorkflowStartBody;
    [RecordType.NodeNudge]: NodeNudgeBody;
    [RecordType.NodeStarted]: NodeStartedBody;
    [RecordType.NodeSucceeded]: OutcomeBody;
    [RecordType.NodeFailed]: OutcomeBody;
    [RecordType.NodeCrashed]: NodeCrashedBody;
    [RecordType.Handoff]: HandoffBody;
    [RecordType.AgentUsage]: AgentUsageBody;
    [RecordType.Artifacts]: ArtifactsBody;
    [RecordType.Log]: LogBody;
    [RecordType.Heartbeat]: HeartbeatBody;
    [RecordType.RecordRejected]: RecordRejectedBody;
    [RecordType.WaitMarker]: undefined;
    [RecordType.RunEnd]: undefined;
  }
  type KnownJournalRecord = { [T in RecordType]: JournalRecord<T, BodyFor[T]> }[RecordType];

  // `parseJournal` keeps a line with an unknown type as the raw envelope,
  // so a newer journal still groups by node (REQ-23).
  interface RawRecord { type: string; tick: WorkflowTick; body?: unknown }
  type ParsedRecord = KnownJournalRecord | RawRecord;

  // 5. Dispatch data: how the engine hands out the folders

  interface DispatchDirs { handoff: string; artifacts: string; log: string; workspace: string } // new
  interface DispatchInfo { /* existing fields */ dirs: DispatchDirs }       // changed: only dirs is new; step and attempt exist
  ```

- E-2: One envelope for every line: `type`, `tick`, optional `body`. The tick holds the time, the node path, the step and the attempt. No line repeats the run id. The `workflow-start` record holds the run id and the format version in its body.
  - Confirmed by: `head -1` shows the `workflow-start` record with the run id, and every line carries a tick.
- E-3: Lifecycle records with flat bodies: `workflow-start`, `node-nudge`, `node-started`, `node-succeeded`, `node-failed`, `node-crashed`, `heartbeat`, `wait-marker`, `run-end`. A heartbeat carries the progress of the agent. A heartbeat, a wait marker or a nudge refreshes the open visit and opens no new one.
  - Confirmed by: a visit has one started record and one terminal record, and a fold of a journal with heartbeats shows one visit per dispatch.
- E-4: `WorkflowShape` as a named type: the start node, every node with id, title, kind and nesting, and the transitions by event. It strips the content of `workflow.ts`. The run diagram renders from the shape, not from the workflow module.
  - Confirmed by: a visualizer draws the flow from the shape alone, and the diagram command of the CLI renders from the shape of a journal header through the kit renderer.
- E-5: The layout of a run, as one tree:

  ```
  .darkf/
  +-- registry/<runId>.json        the CLI: one entry per run
  +-- run/<runId>/
      +-- process/                 the OS process, foreground or detached
      |   +-- pid                  pid, start time, boot id; the ready flag
      |   +-- log                  stdout and stderr, tagged out or err
      +-- record/                   the history of the run
      |   +-- journal.jsonl        the timeline index
      |   +-- handoff/             <step>-<node>.<attempt>.json per attempt
      |   +-- artifacts/           <step>-<node>.<attempt>/ per visit
      +-- workspace/               the working files of the workflow
  ```

  `.darkf/` holds only `registry/` and `run/`. The tick of a record names the node, so no visit folder exists.
  - Confirmed by: `ls -R .darkf/run/<runId>` shows exactly this tree.
- E-6: Writer rules. The engine and the kit log function write the journal. An agent writes its own handoff file. A script checks in artifacts through the kit helper. The workflow owns `workspace/`, and the engine never reads it. Nothing else writes into `.darkf/`.
  - Confirmed by: after a run, every file in the run folder traces to one of these writers.
- E-7: The node API: two kit functions. The check-in helper copies a file into the artifacts folder, and the engine hashes it. The log function appends a `log` record to the journal, in the process of the engine. The `log` record is the only record whose body a node fills.
  - Confirmed by: three log calls leave three `log` records with the time and the level of each call, and an artifact hash matches its record.
- E-8: A process that holds only the run folder states what the run is, where it is, how it ended, and draws the flow of the workflow.
  - Confirmed by: the fold and the diagram render with no `workflow.ts`, no registry entry and no other file.
- E-9: Each affected spec gets a section that names this spec and the parts it changes. `registry-lifecycle` is superseded for the ready file and the worker log.
  - Confirmed by: each affected spec has such a section.

## Non-goals

- NG-1: Sending the journal anywhere. A consumer owns that.
- NG-2: Control of a run from outside.
- NG-3: The payload of the plan, spec and usage records. Their producer specs own it.
- NG-4: Live streaming of agent messages and tool calls.
- NG-5: Retention, cleanup and any cap on the disk use of a run. A future `darkf clean` owns it.
- NG-6: Support for old runs. The old layout breaks, with no migration and no fallback.
- NG-7: Failure entries of retried attempts. A separate spec owns them.

## Existing behavior

- The `journal` draft owns the typed records, the heartbeat, the kit exports and the run fold. This idea keeps them and reshapes them.
- `agent-handoff` owns the handoff contract and the path rule. This idea moves the file, adds the attempt to the name and extends it to script nodes.
- `registry-lifecycle` owns readiness and the worker log. The pid file supersedes the ready file.
- `detached-run-monitor` owns `start`, `status`, `monitor` and the registry. `live-runtime` owns their runtime view.
- `agent-liveness` owns stall events. `usage-limit-backoff` owns the wait markers.
- `failed-terminal` owns the failure grade. `output-validation` owns the checks of the output.
- The visualization pipeline draws the diagram of the run from the workflow module today (`renderActive` in the CLI).

## Platform principles

- Only the engine and the kit log function write the journal. The log function runs in the process of the engine. A node never writes a journal line by hand.
- The journal alone shows the execution of a run. The git commit in the header gives the source, and the shape gives the flow.
- A write of the record never blocks a run for more than 15 seconds and never changes its outcome. A rejected record leaves a marker.
- A file in `record/` does not change after its writer ends it. Each reference carries a hash. The engine does not prevent a change.
- The engine never reads `workspace/`.
- Directory paths come from the dispatch data, from one source. No code builds a run path by hand.
- Every file of a run is outside `.darkf/`, or inside the run directory and written through the kit functions.
- The kit surface is versioned. A change to an exported type raises the package version.

## Decisions

- D-1: The journal is a timeline index. Details sit in linked files, each with path, hash, byte count and media type.
- D-2: Node output is always externalized. No threshold, no inline output, no summary.
- D-3: The registry is an enum with a body table, not a string union. Policy subsets (nudgeable kinds) stay in engine code, not in the format.
- D-4: The record types carry the lifecycle in their names. Bodies are flat and compose shared types: `FileRef`, `OutcomeBody`, `WorkflowShape`, `CrashKind`.
- D-5: The tick carries the clock. No visit counter exists; the path is unique and the step counts leaf visits.
- D-6: The pid file is the ready flag, written atomically after the module loads, with pid, start time and boot id. The process log is a tee of stdout and stderr in both foreground and detached runs.
- D-7: The three folders are `process/`, `record/` and `workspace/`.
- D-8: The attempt is part of every per-node file name. A resumed run continues the step counter.
- D-9: The log function appends the record directly to the journal, with a message of at most 512 bytes.
- D-10: The shape renders the diagram of the run. The renderer reads the shape of the `workflow-start` record.
- D-12: The `workflow-start` body holds `formatVersion`, one integer that names the record registry and the run layout. A breaking change to a body, a type name or a file location bumps it. An additive change does not. `parseJournal` returns the version, and a reader that meets a higher version still reads and may warn.
- D-13: The kit exports the renderer from `WorkflowShape` to a diagram language, and the diagram command of the CLI uses it.
- D-14: The usage of an agent attempt sits in an `agent-usage` record in the journal, with input tokens, output tokens, cached input tokens and an optional dollar cost. There is no usage file. The runner reports the usage, and the engine writes the record when the run advances on from the node.
- D-15: A checked-in file is at most 10 MB, because artifacts hold text files. Past the limit the check-in writes no record for the file, and a journal record names the reason.

## Open questions

none
