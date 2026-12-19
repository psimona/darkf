---
status: approved
---

# Journal design: the authoritative record of a run

## Need

A reader of a run must state the facts of the run from the run folder alone (REQ-8). Today the journal holds node events with no record type, and each event holds the full output inline. The journal is too large to read as a timeline (REQ-2). The flow of the workflow comes from `workflow.ts`, not from the data of the run (REQ-4). The files of a run sit in folders with no rule for who writes what, when and where (REQ-5). This design makes the journal a typed timeline index. Every detail sits in a file that the journal names. The run gets one layout with writer rules. The owner of the run, `status`, `monitor`, `report` and outside tools are the readers.

## Success Criteria

- `head -1` of a journal shows the `workflow-start` record with the run id, `formatVersion` and the workflow shape (REQ-2, REQ-4).
- Every line carries `type` and `tick`, and `type` is a value of the closed `RecordType` registry (REQ-1, REQ-2).
- A visit holds one started record and one terminal record. A fold of a journal with heartbeats, nudges and wait markers shows one visit per dispatch (REQ-3).
- The `node-started` body of an agent dispatch holds the effective model, and the body of a script dispatch holds no `model` field (agent-telemetry REQ-1, REQ-2).
- A visualizer draws the flow of the workflow from the shape in `workflow-start` alone (REQ-4). `darkf render` draws through `WorkflowShape`, and no graph file sits in `.darkf/` (REQ-11).
- `ls -R .darkf/run/<runId>` shows the tree of this design, and `.darkf/` holds only `registry/` and `run/` (REQ-5).
- A checked-in file sits in `record/artifacts/`, its hash matches the `FileRef` in its `artifacts` record, and only the check-in helper writes there (REQ-7).
- Three log calls leave three `log` records with the time and the level of each call (REQ-14).
- Each handoff file in `record/handoff/` has a `handoff` record with its `FileRef` (REQ-15).
- The accepted agent attempt leaves one `agent-usage` record at node exit, before routing. A crashed node and a result with no usage leave none. A fold sums the tokens of a run. No usage file exists (REQ-16).
- A checked-in file past its limit leaves a record that names the reason (REQ-17, NFR-4).
- A process with only the run folder folds the run state and renders the flow diagram (REQ-8).
- `parseJournal` returns a line with an unknown type as the raw envelope, without an error (REQ-10).
- A slow write ends at 15 seconds. The run goes on (NFR-1).

## Non-Functional Requirements

| NFR ID | Requirement Summary | Design Response | Verification Approach |
|--------|---------------------|-----------------|-----------------------|
| NFR-1 | One write stops at 15 seconds. The run goes on. | The writer holds one append at a time. For each append, the writer starts a 15 second clock. A write that does not end in 15 seconds becomes a `record-rejected` marker. | A test hangs a write past the limit and sees the marker. |
| NFR-2 | A `log` message is at most 512 bytes. | The log function cuts the message at a UTF-8 boundary. | A test cuts a message in the middle of a group of more than one byte and reads back whole content. |
| NFR-4 | One checked-in file is at most 10 MB. | The helper reads the file length first. Past the limit it copies nothing. | A test checks in an 11 MB file. It finds no copy. |

## Components and Composition

The design changes more than one component. The module layers follow `.dependency-cruiser.mjs`. Core is the leaf. Engine imports only core. CLI and kit sit on top. The diagram of the previous design named a usage file and a `heartbeatSeconds` field on `WorkflowDef`. This design has none of them. The PRD moves usage into the journal (REQ-16). The `heartbeatMs` setting of `RunOptions` stays.

| Component | Phrase | In | Out |
|---|---|---|---|
| Record registry | The closed set of record types and their bodies | none | `RecordType`, `JournalRecord`, body types |
| Workflow shape mapper | Maps a workflow definition to its shape | `WorkflowDef` | `WorkflowShape` |
| Shape renderer | Draws a shape as a Mermaid state diagram | `WorkflowShape` | Mermaid text |
| Journal writer | Appends records with the timeout and the markers | typed record | journal line, or a `record-rejected` marker |
| Node recorder | Builds the lifecycle records of the dispatch loop | the loop state of `run()` | lifecycle records |
| Script handoff writer | Writes the handoff file of a script node | `NodeResult` of a script | file in `record/handoff/`, `FileRef` |
| Node functions | The kit log function and check-in helper for a node | message, or source path and node id, `DispatchInfo` | `log` record, file copy, `FileRef`, reject reason |
| Run paths | The one source of every run path | root dir, run id, step, node, attempt | paths of `process/`, `record/`, `workspace/` and dispatch files |
| Process files | Writes `process/pid` and `process/log` | pid, boot id, process output | `pid` file, tagged log lines |
| Journal reader and run fold | Parses lines and folds the run state | journal text | `ParsedJournal`, run digest, shape |
| Usage reader | Reads the usage of an agent dispatch from the result | the output of the agent runner | `NodeResult.usage` |

Connections:

- The engine hands each record to the Journal writer. Only the engine appends (REQ-1, D-14). The Node functions hand their records to the engine, and the engine appends them in its own process.
- The Node recorder follows the dispatch loop. It gives each lifecycle record to the Journal writer (REQ-3).
- The Script handoff writer and the Node functions read their paths from Run paths, and Run paths fills `DispatchInfo.dirs` (D-19).
- The engine assembles the shape once with the Workflow shape mapper and stores it in the `workflow-start` body (REQ-4).
- The CLI calls the Shape renderer for `render`, and the run fold for `status`, `monitor` and `report` (REQ-8, REQ-11).
- The Journal reader parses what the Journal writer wrote, and the run fold reads its records (REQ-10).
- The Usage reader puts the usage of a dispatch into its `NodeResult`. The engine reads it and writes the accepted attempt's `agent-usage` record at node exit (REQ-16).

```mermaid
flowchart TD
    subgraph core["darkf core"]
        subgraph core_model["domain.model"]
            REG["RecordType registry and body table (new)"]
            REC["JournalRecord and WorkflowTick (new)"]
            BODIES["Body types and FileRef and CrashKind (new)"]
            SHAPE["WorkflowShape types (new)"]
            WDEF["WorkflowDef"]
            SDEF["StateDef (changed: title)"]
            NRES["NodeResult (changed: usage)"]
            ROPTS["RunOptions (changed: onEvent)"]
            DINFO["DispatchInfo (changed: dirs)"]
            NSTAT["NodeStatus"]
        end
        subgraph core_service["domain.service"]
            SHMAP["Workflow shape mapper toWorkflowShape (new)"]
            PARSE["parseJournal (new)"]
            OLDPARSE["parseEventLog (deleted)"]
            FOLDRUN["Run fold foldRun (new)"]
            PATHS["Run paths (new)"]
        end
        MERMD["renderMermaid and renderActive (deleted)"]
        NEV["NodeEvent (deleted)"]
    end
    subgraph engine["darkf engine"]
        subgraph eng_service["domain.service"]
            RUN["run() dispatch loop (changed)"]
            NREC["Node recorder (new)"]
            HW["Script handoff writer (new)"]
            USAGE["Usage reader of NodeResult (new)"]
        end
        subgraph eng_out["adapter.outbound"]
            JW["Journal writer (changed from eventLog.ts)"]
        end
    end
    subgraph kit["darkf kit"]
        subgraph kit_service["domain.service"]
            RS["Shape renderer renderShape (new)"]
            FOLD["foldJournal, foldReport, classifyTerminal (changed)"]
            NODEFN["Node functions: log, check-in helper (new)"]
            HPATH["handoff path functions (changed)"]
        end
        subgraph kit_out["adapter.outbound"]
            AGENTS["Agent runners claude-code, opencode (changed)"]
        end
        UPATH["usagePath (deleted)"]
        READY["readyPath, workerLogPath (deleted)"]
    end
    subgraph cli["darkf cli"]
        subgraph cli_in["adapter.inbound"]
            CMDS["runCmd, startCmd, workerCmd (changed)"]
            READ["statusCmd, monitorCmd, reportCmd (changed)"]
            RENDERCMD["renderCmd (changed)"]
        end
        subgraph cli_out["adapter.outbound"]
            PROC["Process files: pid and log tee (changed)"]
            USGSUM["readUsageSummary (deleted)"]
            LASTRUN["last-run.mmd write (deleted)"]
        end
    end
    subgraph disk["run folder"]
        REGF["registry/runId.json"]
        PIDF["process/pid (new, replaces ready, deleted)"]
        LOGF["process/log (new, replaces worker.log, deleted)"]
        JRN["record/journal.jsonl (changed)"]
        HF["record/handoff/ (changed)"]
        ART["record/artifacts/ (new)"]
        USG["usage/ (rows deleted)"]
        WS["workspace/ (new)"]
    end
    WDEF -->|"definition"| SHMAP
    SDEF -->|"title"| SHMAP
    SHMAP -->|"WorkflowShape"| SHAPE
    SHAPE -->|"shape"| REG
    REG -->|"workflow-start body"| JW
    RUN -->|"loop state"| NREC
    NREC -->|"lifecycle records"| JW
    RUN -->|"script result"| HW
    HW -->|"handoff file, FileRef"| JW
    RUN -->|"agent result"| USAGE
    USAGE -->|"agent-usage record"| JW
    RUN -->|"heartbeat, wait-marker"| JW
    RUN -->|"rootDir, runId"| PATHS
    PATHS -->|"DispatchDirs"| DINFO
    DINFO -->|"dirs, step, attempt"| AGENTS
    AGENTS -->|"NodeResult.usage"| USAGE
    AGENTS -->|"agent writes handoff"| HF
    HPATH -->|"paths from"| PATHS
    UPATH -.->|"deleted"| AGENTS
    NODEFN -->|"log record, reject reason, FileRef"| JW
    NODEFN -->|"copied file"| ART
    JW -->|"typed lines"| JRN
    JRN -->|"text"| PARSE
    PARSE -->|"ParsedJournal"| FOLDRUN
    FOLD -->|"reads shape, digest"| FOLDRUN
    FOLD -->|"digest, state"| READ
    SHAPE -->|"shape of workflow-start"| RS
    RS -->|"Mermaid text"| RENDERCMD
    RS -->|"reads WorkflowShape"| SHMAP
    CMDS -->|"workflow, options"| RUN
    CMDS -->|"pid, boot id, output"| PROC
    PROC -->|"atomic pid file"| PIDF
    PROC -->|"tagged lines"| LOGF
    CMDS -->|"reads pid file"| PIDF
    READY -.->|"deleted"| CMDS
    USG -.->|"deleted, usage in journal"| READ
    USGSUM -.->|"deleted"| READ
    LASTRUN -.->|"deleted"| CMDS
    MERMD -.->|"deleted"| RENDERCMD
    NEV -.->|"deleted"| JW
    NSTAT -->|"mapped by"| NREC
    NRES -->|"usage, handoff"| HW
    WS -. "engine does not read" .- RUN
    REGF -->|"entry"| READ
```

## Domain Types

### darkf core owns

Core owns the record format and the shape. The engine, the kit and the CLI read them. Core imports no other module of the repository.

```ts
// 1. The envelope: the metadata that every line carries

interface WorkflowTick {                   // new: the clock and the place in the workflow
  at: number;                              // epoch milliseconds
  path: string[];                          // enclosing composites and the node; unique
  step: number;                            // leaf visits in the run; 0 at the start
  attempt: number;                         // retries and nudges inside the visit
}

// One envelope for every line. The discriminant is `type` (REQ-1).
interface JournalRecord<T extends RecordType = RecordType, B = undefined> {   // new
  type: T;
  tick: WorkflowTick;
  body?: B;
}

// 2. The body types

interface WorkflowStartBody {              // new: the identity of the run and the flow
  formatVersion: number;                   // one integer for the registry and the layout (D-12)
  runId: string;
  pid: number;
  message?: string;
  repositoryRemote?: string;
  source: { commit?: string; dirty: boolean };
  shape: WorkflowShape;                    // the flow of the workflow (REQ-4)
}
interface NodeStartedBody {                // new: a dispatch opens
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
  model?: string;                          // effective model, agent dispatches only
}
interface NodeNudgeBody {                  // new: the engine re-enters the attempt
  reason: CrashKind;
}
interface OutcomeBody {                    // new: a visit reached a verdict; shared by two types
  event?: string;
  agentSessionId?: string;
}
interface NodeCrashedBody {                // new
  reason: CrashKind;
  text?: string;                           // at most 512 bytes, for the kinds that carry text
}
interface HeartbeatBody {                  // new: the progress of the agent
  agentStepCount?: number;
  agentIdleMs?: number;
}
interface HandoffBody { file: FileRef }    // new
interface AgentUsageBody {                 // new: the accepted attempt (REQ-16)
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;              // when the harness reports them
  costUsd?: number;                        // when the harness reports one
}
interface ArtifactsBody { files: FileRef[] } // new
interface LogBody {                        // new: one line of the log of a node
  level: "debug" | "info" | "warn" | "error";
  message: string;                         // at most 512 bytes, cut at a UTF-8 boundary
}
interface WaitMarkerBody {                 // new: the payload of usage-limit-backoff (D-25)
  probe: number;
  nextAttemptAt: number;
  waitedMs: number;
}
interface RunEndBody {                     // new: the outcome of the run (D-24)
  outcome: "succeeded" | "failed" | "crashed";
}
interface RecordRejectedBody { reason: RejectReason; path?: string }        // new

// 3. Shared types that bodies compose

interface FileRef {                        // new
  path: string;                            // relative to .darkf/run/<runId>/
  sha256: string;
  bytes: number;
  mediaType: string;
}

enum CrashKind {                           // new: the closed set of the reason kinds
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
type RejectReason = "write-timeout" | "file-missing" | "file-too-large" | "invalid-record"; // new

// The flow of a workflow: nodes, nesting and transitions by event. No prompt,
// no script file, no model and no engine setting (REQ-4).
interface WorkflowShape { start: string; nodes: ShapeNode[] }   // new
interface ShapeNode {                       // new
  id: string;
  title: string;                            // the def name when the def holds no title
  kind: "agent" | "script" | "composite";
  parent?: string;                          // the enclosing composite
  initial?: string;                         // composite only: the first child
  transitions: ShapeTransition[];           // empty for a composite
}
interface ShapeTransition {                 // new
  event?: string;                           // absent for a next edge
  target: string;                           // a node id, or [*] done, [-] failed
}

// 4. The registry: the closed set of types (REQ-1)

enum RecordType {                          // new; the values are the strings on disk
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
  WaitMarker        = "wait-marker",
  RunEnd            = "run-end",
}
interface BodyFor { /* one body type per record, as in the blocks above */ } // new
type KnownJournalRecord = { [T in RecordType]: JournalRecord<T, BodyFor[T]> }[RecordType]; // new

// parseJournal keeps a line with an unknown type as the raw envelope (REQ-10)
interface RawRecord { type: string; tick: WorkflowTick; body?: unknown }     // new
type ParsedRecord = KnownJournalRecord | RawRecord;                          // new

interface ParsedJournal {                  // new
  formatVersion: number;                   // from the workflow-start body (D-12)
  records: ParsedRecord[];
}

// 5. Dispatch data

interface DispatchDirs { handoff: string; artifacts: string; workspace: string } // new
interface DispatchInfo { /* existing fields */ dirs: DispatchDirs }              // changed
interface NodeResult { /* existing fields */ usage?: AgentUsageBody }            // changed
interface StateDef { /* existing fields */ title?: string }                      // changed
```

- **Journal record.** Every line holds `type` and `tick`. The journal of a run belongs to one run, so no line holds the run id again. The `workflow-start` body holds it (REQ-2).
- **Workflow tick.** The tick holds the time, the node path, the step and the attempt. The path is unique, so no visit counter exists (D-5). The records of the run itself carry the empty path, step 0 and attempt 0 (REQ-2).
- **Workflow start.** The `workflow-start` record is line 1. `source.commit` is the git `HEAD` of the workflow source, and `source.dirty` is `true` when the source differs from it or no commit exists (REQ-2, REQ-4).
- **Node records.** `node-started` opens a dispatch. `node-succeeded` and `node-failed` close it with the routing event. `node-crashed` closes it with the kind of the reason. `node-nudge` marks a re-entry and holds the kind that caused it (REQ-3).
- **Model.** `NodeStartedBody.model` holds the effective model of an agent dispatch: the state's `agent.model` pin, else the workflow default `agent` model that `per-node-runner` defines. A script dispatch leaves the field absent. A nudge opens no visit, so it adds no second `node-started` record (REQ-3).
- **Heartbeat.** A heartbeat refreshes the open visit and opens no new one. The body holds the progress of the agent (REQ-3).
- **Wait marker.** A wait marker refreshes the open visit and opens no new one. Its body is the payload of `usage-limit-backoff` (REQ-3, D-25).
- **Run end.** The engine writes `run-end` with the outcome when the run ends (REQ-3, D-24).
- **File reference.** A reference holds path, hash, byte count and media type, and every reference carries a hash (D-1, D-17).
- **Crash kind.** `CrashKind` holds the kind field of the existing `CrashReason` union as a closed `enum`. The engine maps a `CrashReason` to its kind, and the record holds only the short text of `node-crashed`, with no other `CrashReason` payload (REQ-3).
- **Registry.** Only a release of darkf adds a type. The values are the strings on disk, so a person can read a line without the code (REQ-1, D-3).
- **Unknown type.** `parseJournal` returns a line whose type it does not know as a `RawRecord`, and the reader skips its body (REQ-10).
- **Shape.** The shape holds the start node, every node with id, title, kind and nesting, and the transitions by event (REQ-4). `ShapeNode.title` comes from the new `title` field of `StateDef`, or from the id.
- **Dispatch data.** The engine hands the folders of a dispatch to its runner or script through the new `dirs` field of `DispatchInfo` (D-19). `NodeResult.usage` carries the usage numbers of an agent dispatch. The engine strips it before the result becomes the handoff of the next node.

### darkf engine owns

The engine owns the write of every journal line (D-14).

- **`onEvent`.** `RunOptions.onEvent` carries the typed `JournalRecord` of each line. It replaces the erased `NodeEvent` (REQ-1).
- **Runner output.** The engine reads the stdout and the stderr of the runner process. It keeps only the fields of the journal. The session stays with the runner. The run folder holds no copy of it (NG-4).
- **Write guard.** For each append, the writer starts a 15 second clock (NFR-1, D-16).

### darkf kit owns

The kit owns the node functions and the renderer. Outside consumers import the record types, `parseJournal`, `foldRun` and `renderShape` from the kit entry `darkf/src/exports.ts`. The kit reads core (D-13).

- **`log` (new).** The log function takes a level and a message, and gives a `log` record to the engine writer.
- **`checkInArtifact` (new).** The check-in helper takes a source path, the node id of the dispatch and `DispatchInfo`, and gives a `FileRef`. It gives an error when it refuses the file.
- **`renderShape` (new).** The shape renderer takes a `WorkflowShape` and gives Mermaid text.

- **Node functions.** The log function and the check-in helper run in the process of the engine. The engine hands them a writer of its own, and they hand their records to it. The records of a node go through the engine writer at one point in the process. A workflow cannot write a journal line by hand (REQ-1, D-14, D-9). The `log` record is the only record whose body a node fills (REQ-14).

### darkf cli owns

- **Process files.** `process/pid` holds `pid`, `startedAt` and `bootId`, written in one atomic step after the workflow module loads (D-6). `process/log` holds the tagged stdout and stderr lines of the run, in the foreground and detached (D-6).

## Storage

This part serves REQ-5. The run writes one tree under `.darkf/run/<runId>/`:

```text
.darkf/
+-- registry/<runId>.json        the CLI: one entry per run, shape unchanged
+-- run/<runId>/
    +-- process/
    |   +-- pid                  the ready flag (D-6)
    |   +-- log                  tagged stdout and stderr
    +-- record/
    |   +-- journal.jsonl        the timeline index
    |   +-- handoff/             <step 5 digits>-<node>.<attempt>.json
    |   +-- artifacts/           <step 5 digits>-<node>.<attempt>/
    +-- workspace/               the working files of the workflow
```

- The journal is an append-only JSONL file. One line per record, written in run order (REQ-1, REQ-2).
- `record/handoff/` and `record/artifacts/` replace the old `handoff/` and `usage/` folders. This design deletes the old `ready` file and `worker.log`. The names carry the attempt, and the step has 5 digits so the names sort (D-8, D-22).
- A file in `record/` does not change after its writer ends it, and each reference carries a hash. The engine does not prevent a change (D-17).
- The engine never reads `workspace/` (D-18).
- No data migration. The old layout breaks, with no fallback (NG-6).
- Rollout: the layout, the record format, the shape and the readers ship in one release. A journal with no `workflow-start` record is not a correct journal after it.

### Field Classification

The journal stores its records as lines. The engine authors the tick and derives the rest from the run state and the files.

| Field | Authored (stored) | Derived (recomputed) | Storage |
|---|---|---|---|
| `WorkflowStartBody.message` | yes | no | `journal.jsonl` line 1 |
| `WorkflowStartBody.shape` | no | yes | recomputed from `WorkflowDef` by the shape mapper |
| `WorkflowStartBody.source`, `repositoryRemote` | no | yes | read from git by the CLI, stored in line 1 |
| `WorkflowTick.at`, `step`, `attempt` | no | yes | computed by the engine from the loop state |
| `LogBody.level`, `LogBody.message` | yes | no | written by the node through the log function |
| `AgentUsageBody` fields | no | yes | the runner gives them in `NodeResult.usage` |
| `FileRef.sha256`, `bytes`, `mediaType` | no | yes | computed from the file at check-in |
| artifact content | yes | no | `record/artifacts/<step>-<node>.<attempt>/` |
| handoff `{event, output}` | yes | no | `record/handoff/<step>-<node>.<attempt>.json` |

### Data Lifecycle

No delete path. The lifecycle has no N/A case. Retention and removal belong to a future `darkf clean` command (NG-5).

## Core Logic

### Writing the workflow-start record (engine)

The engine writes the first line before it assembles the registry, so a run that fails at start still has it (REQ-2).

1. `runCmd` and `workerCmd` read the git state of the workflow source: the commit, whether it is dirty, and the remote without its credentials.
2. They pass these values and the message to `run()`.
3. `run()` assembles the shape with `toWorkflowShape`, then writes `workflow-start` as line 1. Its tick is the empty path, step 0, attempt 0.
4. A run that dies in the registry build leaves a journal with the `workflow-start` record only.

### Recording a visit (engine)

The Node recorder writes the lifecycle records while the dispatch loop runs (REQ-3).

1. A dispatch opens: the engine writes `node-started` with the runner fields, the session id and, for an agent dispatch, the effective model. A script dispatch writes no `model` field.
2. While the dispatch is open, the engine writes a `heartbeat` at `heartbeatMs`. The body holds the newest progress of the agent.
3. A nudge: the engine writes `node-nudge` with the reason kind. It refreshes the open visit.
4. A usage-limit wait: the engine writes a `wait-marker` with the payload of `usage-limit-backoff`. It refreshes the open visit.
5. The visit closes with one terminal record: `node-succeeded` or `node-failed` with the routing event, or `node-crashed` with the reason kind and its short text.
6. A run ends with `run-end` and the outcome: `succeeded`, `failed` or `crashed`.

The fold reads one visit per dispatch from this, because heartbeats, nudges and wait markers refresh and never open (REQ-3).

### Ending a leaf visit (engine)

1. The engine writes the terminal record. The record holds no output (D-2).
2. For a script node, the Script handoff writer writes `{event, output}` to `record/handoff/<step>-<node>.<attempt>.json`, hashes the file and hands the `handoff` record to the writer. An agent writes its own file there, and the engine hashes it and writes the same record (REQ-15, D-22).
3. The engine writes one `artifacts` record for the visit with the `FileRef` of every checked-in file (REQ-7).

### The check-in helper (kit)

The helper takes the source path, the node id of the dispatch and `DispatchInfo`.

1. The helper reads the length of the source. Past 10 MB it copies nothing, hands a `record-rejected` reason of `file-too-large` to the engine writer, and gives an error to the script (NFR-4, REQ-17).
2. Below the limit it copies the source into `record/artifacts/<step>-<node>.<attempt>/`, computes the hash, byte count and media type, and returns the `FileRef` (REQ-7).
3. Only this helper writes into `record/artifacts/` (REQ-7).

### The log function (kit)

1. The function cuts the message to 512 bytes at a UTF-8 boundary (NFR-2).
2. It assembles a `log` record whose tick holds the time of the call, and hands it to the engine writer (REQ-14, D-9).

### The write guard (engine)

1. The writer appends through a queue. The queue puts the writes one after another, so the lines stay in run order (NFR-1).
2. For each append, the writer starts a 15 second clock. An append that does not end in 15 seconds, or that fails, becomes a `record-rejected` marker with the reason (NFR-1, REQ-17).
3. The writer never gives an error to the dispatch loop. The run goes on with the same outcome (NFR-1, D-16).

### Agent usage (kit runners and engine)

1. Each runner reports the usage of its dispatch in `NodeResult.usage`. The runners no longer write usage files. This design deletes `usagePath` (REQ-16).
2. The engine writes one `agent-usage` record for the accepted attempt at node exit, before routing (REQ-16). A crashed node and a runner that reports no usage write none.
3. There is no usage file. This design deletes `readUsageSummary`. The run fold sums the `agent-usage` records of a run (REQ-16, REQ-8).

### The shape and the diagram (core, kit and CLI)

1. `toWorkflowShape` walks the `WorkflowDef` once and emits one `ShapeNode` per state, with the parent, the first child of a composite, and the transitions by event (REQ-4).
2. `renderShape` draws the shape as a Mermaid state diagram. The drawing code of `renderMermaid` moves onto it. This design deletes `renderMermaid`, `renderActive` and the `.darkf/last-run.mmd` write (REQ-11, D-13).
3. `renderCmd` keeps its arguments: it loads the workflow, maps it to the shape, draws from the shape and prints to the standard output (REQ-11, D-27).
4. `reportCmd` prints the diagram of the run from the shape of its `workflow-start` record (REQ-8).

### Run paths (core)

1. One set of functions assembles every path of a run. The inputs are the root dir, the run id and the dispatch data. No code makes a run path by hand (D-19).
2. The engine fills `DispatchInfo.dirs` from them, and the kit path functions and the prompt contract read the same source (D-19, D-22).

## Failure Behavior

| Condition | Result |
|---|---|
| A journal write takes more than 15 seconds | The writer stops it and writes `record-rejected` with `write-timeout`. The run goes on (NFR-1) |
| A checked-in file is larger than 10 MB | The helper copies nothing and the engine writes `record-rejected` with `file-too-large` (NFR-4, REQ-17) |
| A file that a record names does not exist at visit end | The engine writes `record-rejected` with `file-missing` and no `FileRef` (REQ-17) |
| A reader parses a line with an unknown type | `parseJournal` returns the raw envelope and skips the body, without an error (REQ-10) |
| A reader finds a higher `formatVersion` | It still reads the journal and can print a notice (D-12) |
| A journal line is torn, or the reader cannot parse it | The reader skips the line, as `parseEventLog` does today |
| A run dies before the registry build ends | The journal holds the `workflow-start` record only (REQ-2) |
| The worker dies before `process/pid` exists | `startCmd` reports `failed-start` with the last lines of `process/log`, as `registry-lifecycle` defines |
| A file in `record/` changes after its writer ended it | A reader finds it through the hash in the reference. The engine does not prevent the change (D-17) |
| The workflow source sits outside a git repository | `source.commit` is absent and `source.dirty` is `true` |

Security facts:

- Node output is content that no reader can read as correct. The journal holds only references and fields with a known type. The detail sits in files that a reader opens on purpose (D-1, D-2).
- Every reader reads the journal as input that it must check. `parseJournal` narrows each line and never fails on one line.
- The check-in helper copies content and follows a symlink only to read its source. It never writes through a link.
- `repositoryRemote` has no credentials when it reaches the `workflow-start` record.
- A node can check in a file with data about a person. The journal holds the hash, not the content, and this design does not cover retention (NG-5).

## Delivery Order

1. Core: the record registry, the body types, `toWorkflowShape`, `parseJournal` and the run paths.
2. Engine: the journal writer with limits and the write guard, the Node recorder, the `workflow-start` record, the Script handoff writer and the usage reader.
3. Kit: the node functions, the shape renderer, and the changed folds and runners.
4. CLI: the process files, the render path through the shape, and the readers on the new records.
5. The spec parts of the changed specs (REQ-9) and the version raise of the kit surface (D-21).

Steps 1 to 4 ship in one release, because the old layout breaks (NG-6). Step 5 ships with them.

## Dependencies and Risks

- **agent-handoff:** `handoffPath` moves to `record/handoff/`, the name gains the attempt with the step at 5 digits, and the rule extends to script nodes (D-22).
- **registry-lifecycle:** This design deletes `readyPath` and `workerLogPath`. `process/pid` is the ready flag and `process/log` replaces `worker.log` (D-23). `startCmd` waits on `process/pid` and reads `process/log` for a failed start.
- **detached-run-monitor:** `status`, `monitor` and the resolution read the typed records, and the `run-end` body carries the outcome (D-24).
- **live-runtime and agent-liveness:** the heartbeat becomes a typed record, and its body carries the progress fields (D-25). The `heartbeatMs` setting stays.
- **usage-limit-backoff:** a wait writes a `wait-marker` record with the payload of that spec (D-25).
- **failed-terminal and output-validation:** the `[-]` target stays a shape transition, and the crash kinds keep their names (D-26).
- Each changed spec holds a part that names `journal` and the rules it changes (REQ-9).
- **Risk:** the writer appends through a queue and not at once as the code of today does. The queue gives the write order, and a test pins the order.
- **Risk:** skills and tools outside this repository write files into `.darkf/` today, for example the reader key of the spec workflow. Each of them must move out of `.darkf/` or into the run directory (D-20). The PRD check covers what darkf itself writes.
- The feature has one part: the journal and the run folder. This design does not split into more than one spec.

## Open items

none
