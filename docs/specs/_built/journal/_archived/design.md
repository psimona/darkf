---
status: draft
---

# Journal design: the authoritative record of a run

Implements `prd.md`. The journal becomes a timeline index. Every detail sits in a file that the journal names.

## Need

A reader of a run must state the facts of the run from `journal.jsonl` alone (REQ-1, REQ-17, REQ-30). The readers are `status`, `monitor`, `report`, a viewer and outside tools. Today the journal holds only node events, and each event holds the full output of its node (REQ-2). A node cannot add a log line or a file to it (REQ-4, REQ-39). The files of a run have no layout rule (REQ-6). The owner of the run is the primary user. This design makes the journal the record and gives the run one layout.

## Success Criteria

- The first journal line is the `workflow-start` record with the run id, shape and git state. A run that fails at start still has it (REQ-1, REQ-25).
- No event line holds node output (REQ-2).
- Each leaf event names a handoff file that opens. A composite event names none (REQ-21, REQ-3).
- Handoff file names sort in the order of the steps and hold the attempt (REQ-32).
- A file that a node puts in its artifacts folder appears in the `artifacts` record of its visit with the right hash (REQ-4).
- A log line appears as a `log` record with its level and the time of the call (REQ-38).
- A visualizer draws the flow of the workflow from the shape of the `workflow-start` record alone (REQ-41).
- `ls .darkf .darkf/run/<runId>` shows the tree of REQ-6 for every file that darkf writes. Tools outside this repository write other files there today. Delivery step 7 moves them.
- `darkf start` returns only after `process/pid` exists (REQ-7). `process/log` holds the tagged output of `run` and `start` (REQ-8).
- `parseJournal` returns a record of an unknown type as the bare envelope (REQ-12, REQ-23).
- A long visit shows heartbeat lines at the interval of the workflow (REQ-13, REQ-26, REQ-27). The fold shows one visit per dispatch (REQ-28, REQ-35, REQ-36).
- A record write that takes more than 15 seconds ends, and a `record-rejected` marker names the timeout (REQ-15, REQ-24).
- Code outside the repository imports the record types, `parseJournal` and the run fold from one kit entry. `bun run check` fails when the kit surface changes and the version does not (REQ-16, REQ-18, REQ-19, REQ-29).

## Non-Functional Requirements

The PRD sets no NFR and no constraint.

## Components and Composition

The design changes many components. The layer names follow the module structure of the repository: `core` holds types, `engine` runs a workflow, `kit` is the public surface and `cli` owns the commands. Layers in a module are `domain.model`, `domain.service` and `adapter.outbound` (files and processes).

| Component | Phrase | In | Out |
|---|---|---|---|
| Journal record types | Typed lines of the journal | none | the `RecordType` registry, `JournalRecord` union |
| Workflow shape mapper | Maps a workflow to its shape | `WorkflowDef` | `WorkflowShape` |
| Run paths | The one source of run folders | root dir, run id, step, node, attempt | paths of `process/`, `record/`, `workspace/` and dispatch folders |
| Journal writer | The writer of the records of the engine | typed record | journal line, or a `record-rejected` or `records-truncated` marker |
| Visit recorder | Records files of a node at the end of an attempt | dispatch folders | `artifacts` and `log` records |
| Handoff writer | Writes the handoff file of a script node and assembles each reference | `NodeResult` | handoff file, `handoff` record |
| Header source | Reads git state and the message | workflow dir, message | `commit`, `workflowDirty`, `repositoryRemote` |
| Process files | Writes `process/pid` and `process/log` | process output, boot id | `pid` file, `log` file |
| Check-in helper | Copies a source file into the artifacts folder of a script node. It follows symlinks and reports a source that it cannot read | source path, `DispatchInfo` | file in the artifacts folder |
| Prompt contract | Tells an agent its folders | dispatch folders | prompt |
| Journal reader and fold | Reads records and folds a run | journal file | `ParsedJournal`, `JournalDigest` |
| Kit entry and surface guard | Exports the kit and checks its version | kit exports, `package.json` | pass or fail of `bun run check` |

Connections:

- The CLI calls Header source, then passes its output and the message to `run()`.
- The engine calls Run paths for every folder and gives them to runners as dispatch data (D-11).
- The engine hands each record to the Journal writer. No other component writes the journal (D-7).
- The Handoff writer gives its `handoff` record to the Journal writer for a leaf visit.
- The Visit recorder reads the dispatch folders that Run paths names. It gives records to the Journal writer.
- The Process files component runs in `runCmd` and `workerCmd`. `startCmd` reads its `pid` file again and again.
- The Journal reader and fold read what the Journal writer wrote. The kit entry exports them.

```mermaid
flowchart TD
    subgraph core["darkf core"]
        subgraph core_model["domain.model"]
            REC["JournalRecord types (new)"]
            NEV["NodeEvent (changed)"]
            SHAPE["WorkflowShape (new)"]
            HREF["FileRef (new)"]
            DINFO["DispatchInfo (changed)"]
            WDEF["WorkflowDef (changed)"]
        end
        subgraph core_service["domain.service"]
            SHMAP["Workflow shape mapper (new)"]
            PARSE["parseJournal (new)"]
            PATHS["Run paths (new)"]
        end
    end
    subgraph engine["darkf engine"]
        subgraph eng_service["domain.service"]
            RUN["run() loop (changed)"]
            ROPT["RunOptions (changed)"]
            STEP["Step counter (changed)"]
            COLL["Visit recorder (new)"]
            HW["Handoff writer (new)"]
        end
        subgraph eng_out["adapter.outbound"]
            JW["Journal writer (changed)"]
        end
    end
    subgraph kit["darkf kit"]
        subgraph kit_service["domain.service"]
            FOLD["Run fold (changed)"]
            CHK["Check-in helper (new)"]
            PROMPT["Prompt contract (changed)"]
            KPATHS["Kit path functions in registry.ts and agents/handoff.ts (changed)"]
        end
        subgraph kit_out["adapter.outbound"]
            AGENTS["Agent runners claude-code, opencode (changed)"]
        end
    end
    ENTRY["Kit entry darkf/src/exports.ts at the module root (changed)"]
    subgraph cli["darkf cli"]
        subgraph cli_in["adapter.inbound"]
            CMDS["runCmd, startCmd, workerCmd (changed)"]
        end
        subgraph cli_out["adapter.outbound"]
            HSRC["Header source (new)"]
            PROC["Process files (new)"]
        end
    end
    subgraph disk["run folder .darkf/run/runId"]
        PIDF["process/pid (new, replaces ready)"]
        LOGF["process/log (new, replaces worker.log)"]
        JRN["record/journal.jsonl (changed)"]
        HF["record/handoff (changed)"]
        ART["record/artifacts (new)"]
        USG["record/agent-usage-metrics (changed)"]
        WS["workspace (new)"]
    end
    GUARD["bun run check surface guard (new)"]
    CMDS -->|"workflow dir, message"| HSRC
    HSRC -->|"commit, workflowDirty, remote"| RUN
    CMDS -->|"process output, boot id"| PROC
    PROC -->|"tagged lines, pid record"| LOGF
    PROC -->|"atomic pid file"| PIDF
    CMDS -->|"reads pid file"| PIDF
    CMDS -->|"reads log of a failed start"| LOGF
    CMDS -->|"WorkflowDef, run options"| RUN
    RUN -->|"WorkflowDef"| SHMAP
    WDEF -->|"heartbeatSeconds"| RUN
    ROPT -->|"no heartbeatMs"| RUN
    SHMAP -->|"WorkflowShape"| REC
    RUN -->|"root dir, run id"| PATHS
    PATHS -->|"dispatch folders"| DINFO
    KPATHS -->|"read paths from"| PATHS
    DINFO -->|"folders, step, attempt"| AGENTS
    AGENTS -->|"prompt with folder paths"| PROMPT
    AGENTS -->|"agent writes handoff"| HF
    AGENTS -->|"usage file"| USG
    CHK -->|"copied file"| ART
    RUN --> STEP
    RUN -->|"NodeResult"| HW
    HW -->|"script handoff file"| HF
    HW -->|"FileRef"| JW
    RUN -->|"attempt end"| COLL
    COLL -->|"reads"| ART
    COLL -->|"artifacts records"| JW
    LOGFN -->|"log records"| JW
    RUN -->|"lifecycle records, heartbeats"| JW
    JW -->|"typed lines"| JRN
    JRN -->|"text"| PARSE
    PARSE -->|"records"| FOLD
    FOLD -->|"JournalDigest"| ENTRY
    PARSE --> ENTRY
    REC --> ENTRY
    ENTRY -->|"export surface"| GUARD
    HREF --> REC
    WS -. "engine does not read" .-> RUN
```

## Domain Types

### darkf core owns

Core owns the set of record types. The engine, the kit and the CLI read it. Core depends on no other module.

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
interface RecordsTruncatedBody { limit: "visit" | "run"; discarded: number } // new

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
  RecordsTruncated  = "records-truncated",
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
  [RecordType.RecordsTruncated]: RecordsTruncatedBody;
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


**Envelope**

- **Journal record.** Every line holds `type` and `tick`. The journal of a run belongs to one run, so no line carries the run id again. The `workflow-start` record holds it in its body.
- **Workflow tick.** The tick holds the time, the node path, the step and the attempt. The path is unique, so no visit counter exists. A node that runs again gets a new step. A composite carries the step of the last leaf visit. The records of the run sit at the start node `[*]` with step 0 (REQ-37).

**Body types**

- **Workflow start.** The `workflow-start` record is the first line. `source.commit` is the git `HEAD` of the workflow source. `source.dirty` holds the `workflowDirty` value of REQ-1, and it is `true` when the source differs from that commit, or when no commit exists.
- **Node started.** The `node-started` record opens a dispatch. It holds the runner and the session id (REQ-2).
- **Nudge.** The engine re-enters an attempt with a `node-nudge` record. It holds the reason, and it refreshes the open visit (REQ-42).
- **Node outcome.** A visit ends with `node-succeeded` or `node-failed`. The record holds the routing event (REQ-40).
- **Node crashed.** A crash ends with `node-crashed` and the reason of the `CrashKind` set (REQ-40).
- **Handoff.** A leaf visit has one `handoff` record. A composite has none (REQ-21).
- **Artifacts.** The engine writes one `artifacts` record per visit, with a reference for each file in the artifacts folder of the visit (REQ-4).
- **Log.** A script logs through the log function. The function makes the `log` record and appends it to the journal. The tick holds the time of the call, and the body holds the level and the message. It is the one record whose body a node fills, and it names no file (REQ-38).
- **Heartbeat.** A heartbeat refreshes the open visit and does not open one. Its body holds the progress of the agent (REQ-13, REQ-28).
- **Notices.** A rejected record leaves a `record-rejected` marker with the reason. Past a limit the engine writes one `records-truncated` marker with the count (REQ-24, D-17).

**Shared types**

- **Shape.** The `workflow-start` body holds the shape of the workflow. It holds the start node and every node with its id, title, kind and nesting, and the transitions by event. The shape holds no prompt and no script file. A visualizer draws the flow from it alone (REQ-41).
- **File reference.** A reference holds path, hash, byte count and media type. Every reference carries a hash (D-9).

**Registry**

- **Typed producers.** Only a release of darkf adds a type to the registry (REQ-12). The registry gains the type of a producer when the producing spec is complete. The producing spec owns the payload (REQ-14). `wait-marker` and `run-end` sit in the registry with a body that stays empty until their specs are complete.
- **Unknown type.** A line whose `type` the reader does not know comes back from `parseJournal` as a `RawRecord`, and the reader skips its body (REQ-23, NG-6).

**Dispatch data**

- **Run paths.** Run paths sit in core, in `RunPaths` `{ process, record, workspace }` (new). One function gives the three groups. No code makes a run path by hand.
- **Handoff path.** The path is `record/handoff/<step>-<node>.<attempt>.json`. The step has 5 digits, so the names sort in the order of the steps. A usage file uses the same name under `record/agent-usage-metrics/` (REQ-32, D-22, D-29).
- **Folder rules.** `process/` holds `pid` and `log`. `record/` holds `journal.jsonl`, `handoff/`, `agent-usage-metrics/` and `artifacts/`. `workspace/` belongs to the workflow. `.darkf/` holds only `registry/` and `run/` (REQ-6, D-10, D-23).
- **Dispatch data.** The engine hands the folders, the step and the attempt of a dispatch to its runner or script through `DispatchInfo` (D-11, D-12).

### darkf kit owns

Core owns the paths. The kit owns the fold. The engine, the kit and the CLI read the paths from core. Outside consumers read the fold. The kit reads core.

```ts
interface JournalDigest { /* visits and attempts per node, end, waiting, start */ }   // changed (the name stays, `RunDigest` is not a type)
```

- **Node API.** The kit gives a script two functions. The check-in helper copies a file into the artifacts folder of the script. The log function makes a `log` record and appends it to the journal. Both run in the process of the engine, so the appends stay in order. Only a release of darkf adds a kind of record (REQ-12).
- **Registry.** The kit exports the `RecordType` registry (REQ-16).
- **Run fold.** The fold reads the journal alone. It gives the visits and attempts of each node. It reads `wait-marker` and `run-end` records for the end and the wait state (REQ-17, REQ-30, REQ-31). Heartbeats, wait markers and re-dispatches after a wait refresh the open visit (REQ-28, REQ-35, REQ-36). A wait is on while the last open entry carries a limit wait.

### darkf engine owns

The engine owns the step counter, the attempt counter and the journal write. Only the engine and the kit log function write the journal. The log function runs in the process of the engine (D-7).

- **Step counter.** The step counts leaf visits in a run. A resumed run continues from the highest step in its journal. A resume never overwrites a handoff file (D-27, D-28).
- **Record limits.** The limits are 500 records per visit and 10,000 per run. They are engine settings (D-17).

### darkf cli owns

- **Process files.** `process/pid` holds `pid`, `startedAt` and `bootId`. `process/log` holds stdout and stderr lines with the tag `out` or `err` and no ANSI codes (REQ-7, REQ-8, D-24, D-25).

### Workflow type

`WorkflowDef` gains `heartbeatSeconds`. The floor is 1 and the default is 30. No value turns heartbeats off (REQ-26, REQ-27). The field replaces the field `heartbeatMs` of `RunOptions`, which could set 0. This change breaks the type and raises the minor version (REQ-18).
`StateDef` gains an optional `title`. The shape mapper uses the title of a node, or its id when it names none (REQ-41).

## Storage

This part is a design selection. It serves REQ-6 and REQ-2.

- The run writes the layout of REQ-6 under `.darkf/run/<runId>/`. The registry keeps `.darkf/registry/`.
- `process/pid` replaces `ready`. `process/log` replaces `worker.log`. The registry paths change to `process/pid` and `process/log` (REQ-7, REQ-8).
- A file in `record/` does not change after its writer ends it. The hash in each reference lets a reader find a change. The engine does not prevent a change (D-7, D-9).
- No data migration. An old run folder is not read (NG-6).
- Rollout: the layout, the `workflow-start` record and the typed records ship in one release. A journal with no `workflow-start` record is not a correct journal after this release.

### Field Classification

The journal and the handoff file store their data in files. A node or the CLI authors a field when it supplies it. The engine derives the rest.

| Field | Authored (stored) | Derived (recomputed) | Stored in |
|---|---|---|---|
| `workflow-start.message` | yes | no | `journal.jsonl` line 1 |
| `workflow-start.shape` | no | yes | recomputed from `WorkflowDef` |
| `workflow-start.source`, `repositoryRemote` | no | yes | read from git by the CLI, stored in line 1 |
| `FileRef.sha256`, `bytes`, `mediaType` | no | yes | computed by the engine from the file |
| `tick.step`, `tick.attempt`, `tick.at` | no | yes | computed by the engine |
| handoff `{event, output}` | yes | no | `record/handoff/<step>-<node>.<attempt>.json` |
| artifact content | yes | no | `record/artifacts/<step>-<node>.<attempt>/` |
| `LogBody.level`, `LogBody.message` | yes | no | written by the node through the log function, inline in the journal |

### Data Lifecycle

No delete path — lifecycle N/A. A future `darkf clean` command (NG-5) owns removal and the limits on how large a run can be. `docs/adr/0001-data-lifecycle.md` does not exist yet.

## Core Logic

This part serves REQ-2 to REQ-5. Each rule names its owner.

### Writing the workflow start (cli and engine)

The CLI reads git state. The engine writes the `workflow-start` record (REQ-1, REQ-25, D-26).

1. `runCmd` and `workerCmd` ask Header source for `commit`, `workflowDirty` and `repositoryRemote`. The remote has its credentials removed.
2. They pass these values and the message to `run()`.
3. `run()` writes the `workflow-start` record as its first journal line. Its tick has the path `[*]`, step 0 and attempt 0. It holds `pid` and the shape. The shape names the first node.
4. A run that fails before its first event has a journal with the `workflow-start` record only.

### Ending a visit (engine)

The engine writes files and records at the end of each attempt, also after a crash (D-15, D-16).

1. The handoff writer finds the handoff file. An agent wrote its own file (REQ-33). For a script node the engine writes `{event, output}` to the same path (REQ-34, D-21).
2. The engine hashes the handoff file and writes the `handoff` record with its `FileRef`. The media type of a handoff is `application/json` (REQ-21).
3. The engine writes the terminal record: `node-succeeded`, `node-failed` or `node-crashed`. The record holds no output (REQ-2, REQ-40).
4. The visit recorder lists `record/artifacts/<step>-<node>.<attempt>/`. It hashes each file and writes one `artifacts` record for the visit (REQ-4).

A script node copies a file into its artifacts folder with the check-in helper. The helper follows symlinks in the source and reports a source that it cannot read. At the end of the visit the engine rejects a file larger than 10 MB (D-18).

### Limits and rejects (engine)

- The engine drops a record that fails or that it rejects. It writes a `record-rejected` marker with the reason. The run goes on (REQ-24, D-20).
- The engine stops a record write that runs more than 15 seconds. The marker names the timeout (REQ-15).
- Past 500 records in a visit or 10,000 in a run, the engine discards more optional records. It writes one `records-truncated` marker with the count discarded (D-17). The log function stops on its own at the same limits and appends the marker itself.
- Node events, the `workflow-start` record and the run end markers are not optional. The limits never discard them.

### Heartbeats (engine)

While a dispatch is open, the engine writes a heartbeat record at `heartbeatSeconds`. The body holds the progress of the agent. The interval has a floor of 1 second and a default of 30 (REQ-13, REQ-26, REQ-27).

### Process files (cli)

- After the workflow module loads, the worker writes `process/pid` in one atomic step. `startCmd` returns when the file exists. The file is never removed (REQ-7, D-25).
- The worker and the foreground run tee stdout and stderr into `process/log`. The tee starts first in the entry point. Each line carries the tag `out` or `err` (REQ-8).

### Prompt contract (kit)

The prompt that a runner gives an agent names its handoff folder and its artifacts folder (REQ-10). It states which files to check in and which to keep in `workspace/`. The kit owns this one prompt contract. The two runners use it.

### Reading a journal (core and kit)

`parseJournal` returns the `workflow-start` record, the lifecycle records and all records. A record whose type it does not know comes back as a `RawRecord` (REQ-23). Comparisons use the values of `RecordType`. `parseEventLog` keeps returning node events only, so existing consumers keep working. The public kit entry already exports the fold. The change is that the fold reads typed records, and the kit entry adds the record types and `parseJournal` (REQ-16).

### Kit surface guard (repository)

`bun run check` compares the exported kit surface with the surface of the last release. It fails when the surface changes and `package.json` has the same version. Below 1.0 any change to an exported kit type raises the minor version (REQ-18, REQ-19). From 1.0 a breaking change raises the major version (REQ-29, D-31). A consumer pins the minor version below 1.0.

### Move onto specs that are complete

This feature changes each owner below. The owner keeps its rules.

- `agent-handoff`: the handoff path moves to `record/`, gains the attempt, and extends to script nodes (D-1).
- `registry-lifecycle`: `process/pid` replaces `ready`, and `process/log` replaces `worker.log` (REQ-22, D-2).
- `detached-run-monitor`: `start`, `status` and `monitor` read the new paths. The run end marker keeps its owner (D-3).
- `usage-limit-backoff` REQ-1 to REQ-5: a wait marker refreshes the open visit (REQ-35, D-4).
- `agent-liveness`, `live-runtime`: the heartbeat becomes a typed record with a floor and no off switch (D-4).
- `failed-terminal`, `output-validation`: the engine validates the output before it writes the reference (D-5).
- Each spec of the PRD `related` list gets a part that names this spec and lists the requirements that change (REQ-9, D-30).
- The skills `darkf-usage`, `darkf-writing-workflows`, `build-backend` and the `spec` workflow skills name `process/`, `record/` and `workspace/`, the placement rule and the artifact folder (REQ-11).
- The `spec` workflow skill writes its reader key to `.darkf/run/<runId>/workspace/reader-key.json`. It no longer writes `.darkf/reader-key/<runId>.json` (`~/.claude/skills/spec/workflow/lib/reader.ts`). Then `.darkf/` holds only `registry/` and `run/` (REQ-6).

## Call Tree (Before/After)

The visit end moves node output from the journal line to a file. It also adds the handoff write for script nodes.

### End of a leaf visit — call tree (BEFORE)

```mermaid
flowchart TD
    A["run()<br>dispatch of the node"]
    B["scriptRunner.run or agentRunner.run<br>external call"]
    C["emit(succeeded, result)<br>file append, full output inline"]
    D["createJsonlEventLogger<br>file append"]
    A -->|"1"| B
    B -->|"2, agent writes its own handoff, script writes none"| C
    C -->|"3"| D
```

The output is in two places: in the handoff file of an agent and inline in the journal line. A script node has no handoff file.

### End of a leaf visit — call tree (AFTER)

```mermaid
flowchart TD
    A["run()<br>dispatch of the node"]
    B["scriptRunner.run or agentRunner.run<br>external call, writes into dispatch folders"]
    H["Handoff writer<br>engine (new)<br>file write for script nodes, then file hash"]
    S["Visit recorder<br>engine (new)<br>file read of the artifacts folder"]
    C["Journal writer<br>engine/eventLog.ts (changed)<br>file append, 15 s timeout, no output inline"]
    A -->|"1"| B
    B -->|"2, files in dispatch folders"| H
    H -->|"3, FileRef"| C
    H -->|"4"| S
    S -->|"4, artifacts records"| C
```

The journal line holds a reference and fields that have a known type. Every leaf visit has one handoff file. No journal write waits more than 15 seconds.

## Failure Behavior

- **A run fails before its first event.** The journal holds the `workflow-start` record only (REQ-25).
- **The engine cannot write the `workflow-start` record.** The worker exits with a failure. `process/log` holds the reason. `startCmd` already ended, because `process/pid` exists (REQ-7).
- **The worker ends before `process/pid` exists.** `startCmd` waits up to 10 seconds for the file. Then it reports `failed-start` with the last lines of `process/log` and exits 1. This matches `registry-lifecycle`.
- **The engine rejects an optional record, or its write fails.** The engine drops it and writes `record-rejected` with the reason (REQ-24).
- **A record write takes more than 15 seconds.** The engine stops the write. The run goes on. The marker names the timeout (REQ-15).
- **A checked-in file is larger than 10 MB.** The engine rejects it with a marker (D-18).
- **A file that a record names does not exist.** The engine drops the record. It writes a `record-rejected` marker with the reason `file-missing` (REQ-24).
- **A checked-in source does not read.** This includes a symlink that does not resolve. The check-in helper reports the error to the script. The engine hashes no file for it (D-18)
- **A visit passes 500 records, or a run passes 10,000.** The engine writes one `records-truncated` marker (D-17)
- **A reader finds an unknown record type.** It skips the line (REQ-23)
- **A reader finds a journal with no `workflow-start` record.** It reports that it found no run. It reads no inline output (NG-6)
- **A file in `record/` changes after its writer ended it.** A reader finds it by the hash. The engine does not prevent it (D-7)
- **Git is not present or the workflow is outside a repository.** `commit` is absent. `workflowDirty` is `true`.

### Security

- Treat node output as not safe. The journal holds only references and fields that have a known type. Detail stays in files that a reader opens when it needs them.
- The engine reads only `record/artifacts/` of the dispatch. It never reads `workspace/` (D-10).
- The check-in helper follows symlinks in the source of a checked-in file. It copies content and does not write through the link. A source that it cannot read is an error of the helper, and the script sees it (D-18).
- The `repositoryRemote` has credentials removed before it reaches the `workflow-start` record.
- A node can check in a file with data about a person. The journal holds a hash, not the content. Retention belongs to NG-5.

## Delivery Order

1. Core: record types, workflow shape mapper, `parseJournal` by type.
2. Run paths in core, new handoff and usage names, `DispatchInfo` dirs.
3. Engine: `workflow-start` record, typed writer with timeout and limits, handoff writer, visit recorder, log records, heartbeat record and `heartbeatSeconds`.
4. CLI: Header source, `process/pid`, `process/log`, use of the new paths in `status`, `monitor` and `start`.
5. Prompt contract and check-in helper.
6. Kit entry, run fold in the kit entry, and the surface guard in `bun run check`.
7. Spec parts for related specs (REQ-9, REQ-22) and the skills (REQ-11).

Steps 1 to 6 ship in one release, because a journal with no `workflow-start` record is not accepted after it. Steps 6 and the version raise ship together (REQ-18, REQ-19). An outside consumer waits on that release.

## Dependencies and Risks

- **`journal-readers`, `resume-from-journal`, `run-recording`, `report-nodes`, `plan-loop`, `stale-running-pointer`, `healthy-run-exit-status`:** Each draft spec keeps its behavior. Each reads the new header and paths. Each producer names its record type (REQ-14).
- **`registry-lifecycle`:** the `ready` file and `worker.log` move. `startCmd` reads `process/log` for the output of a failed start.
- **Risk:** The log tee starts after the runtime loads the entry point. A failure before that point leaves no tagged line. `startCmd` then reports a failed start with no log lines.
- **Risk:** The record limits are provisional. The measured maximum is 2,967 events in one run. A tuning pass uses measured runs (cut-line).
- **Risk:** The PRD has 36 Must and Should requirements. The feature has one part, the journal, so this design does not split it.

## Open items

none
