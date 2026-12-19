---
status: draft
---

# Journal Design Document

## Need

A reader of a run cannot state the facts of the run from `journal.jsonl` alone (REQ-8). Today the journal holds only node events with their full output inline, and the flow of the workflow comes from `workflow.ts` (REQ-2, REQ-4). A node cannot check in an artifact file or append a log record to the journal (REQ-7, REQ-14). The files of a run sit in folders with no rule for who writes what and where (REQ-5). The owner of the run, agents, visualizers and outside tools read these files. This design makes the journal a typed timeline index with the workflow shape in line 1 (REQ-1, REQ-3, REQ-11). It gives the run folder one layout (REQ-5, REQ-15, REQ-16).

## Success Criteria

- Every journal line uses a record type from the closed `RecordType` registry and carries one envelope with `type`, `tick` and optional `body` (REQ-1, REQ-2).
- `head -1 .darkf/run/<runId>/record/journal.jsonl` shows the `workflow-start` record with `runId`, `formatVersion` and `shape` (REQ-2, REQ-4).
- `parseJournal` keeps a line with an unknown record type as a raw envelope with its tick and skips its body without an error (REQ-10).
- A visit has one `node-started` record and one terminal record (`node-succeeded`, `node-failed` or `node-crashed`), and a fold of a journal with `heartbeat`, `wait-marker` and `node-nudge` records shows one visit per dispatch (REQ-3).
- When a run ends, the engine writes the `run-end` record with the outcome of the run (REQ-3).
- `darkf render` draws through `WorkflowShape` to the standard output, and `runCmd` writes no `last-run.mmd` file in `.darkf/` (REQ-11).
- `ls -R .darkf/run/<runId>` shows only `process/` (`pid`, `log`), `record/` (`journal.jsonl`, `handoff/`, `artifacts/`) and `workspace/`, with no visit folder and no `usage/` folder (REQ-5, REQ-16).
- Checking in an artifact file copies it to `record/artifacts/<step>-<node>.<attempt>/`, hashes it, and writes an `artifacts` record with its `FileRef` (REQ-7).
- Checking in a file larger than 10 MB or a missing file leaves a `record-rejected` record that names the reason and does not copy the file (REQ-17, NFR-4).
- Three calls to the kit log function leave three `log` records with the call time, the level and a message of at most 512 bytes cut at a UTF-8 boundary (REQ-14, NFR-2).
- Every agent attempt and script visit leaves a file in `record/handoff/<step>-<node>.<attempt>.json` and a matching `handoff` record with its `FileRef` in the journal (REQ-15).
- Three agent attempts leave three `agent-usage` records in the journal with token counts and optional dollar price, and no usage file on disk (REQ-16).
- From `.darkf/run/<runId>/` alone, without `workflow.ts` or a registry entry, `foldJournal` and `foldReport` report what the run is, where it is and how it ended, and the kit renderer draws the flow diagram (REQ-8).
- A journal write that takes more than 15 seconds stops, leaves a `record-rejected` marker with `write-timeout`, and lets the run go on with the same outcome (REQ-17, NFR-1).
- Past 500 engine records in a visit or 10,000 in a run, the writer keeps lifecycle records, discards optional records in the order `heartbeat`, `agent-usage`, `artifacts`, `handoff`, and writes one `records-truncated` marker with the count discarded (NFR-3).
- Each spec in the `related` list (`agent-handoff`, `registry-lifecycle`, `detached-run-monitor`, `live-runtime`, `agent-liveness`, `usage-limit-backoff`, `failed-terminal`, `output-validation`) holds a part that names `journal` and the rules that `journal` changes or supersedes (REQ-9).

## Non-Functional Requirements

| NFR ID | Requirement Summary | Design Response | Verification Approach |
|--------|---------------------|-----------------|-----------------------|
| NFR-1 | Stop a journal write after 15 seconds and continue the run with the same outcome. | The journal writer puts a 15-second timeout on each file write. On timeout it drops the record, writes a `record-rejected` marker with `write-timeout`, and returns without an error. | Unit test with a slow write function that stalls past 15 seconds. Check that the run finishes with its outcome and that the journal holds the `record-rejected` marker. |
| NFR-2 | Cut a `log` message at 512 bytes on a UTF-8 boundary, and exclude `log` records from NFR-3 limits. | The kit log function turns the string into UTF-8 bytes, steps back from byte 512 to a UTF-8 boundary, and appends the `log` record. The engine counters do not count `log` records. | Unit test with a string over 512 bytes and 600 log calls in one visit. Check the byte length, the UTF-8 string, and that all 600 `log` records appear. |
| NFR-3 | Cap engine records at 500 per visit and 10,000 per run. Never count or drop lifecycle records. Discard optional records in order and write one `records-truncated` marker. | The journal writer counts non-lifecycle records per visit and per run. Lifecycle records skip the counter. At the limit, the writer drops `heartbeat`, `agent-usage`, `artifacts` and `handoff` records in priority order and emits one `records-truncated` marker with the discarded count when the visit or run closes. | Unit test emitting 600 optional records in a visit and 10,100 in a run with lifecycle records. Check that all lifecycle records stay and one `records-truncated` marker gives the exact discarded count. |
| NFR-4 | Reject a checked-in artifact file larger than 10 MB and write a record that names the reason. | The check-in helper reads the byte count with `statSync` before copying. When the file is over 10,485,760 bytes, it skips the copy and tells the journal writer to emit `record-rejected` with `file-too-large` and the path. | Unit test that gives a 10,485,761-byte file to the check-in helper. Check that `record/artifacts/` holds no copy and the journal holds `record-rejected` with `file-too-large`. |

## Components and Composition

The repository has 4 module folders under `darkf/src/`: `core`, `engine`, `kit` and `cli`. Inside each module, the layers are `domain.model`, `domain.service`, `adapter.inbound` and `adapter.outbound`.

| Component | Phrase | In | Out |
|---|---|---|---|
| Journal record registry | Defines the closed `RecordType` table, envelope and body types (REQ-1, REQ-2, REQ-3) | none | `RecordType`, `BodyFor`, `JournalRecord`, `ParsedRecord` |
| Workflow shape mapper | Maps a workflow definition to its shape (REQ-4, REQ-11) | `WorkflowDef` | `WorkflowShape` |
| Shape diagram renderer | Renders a Mermaid state diagram from a workflow shape (REQ-8, REQ-11) | `WorkflowShape`, optional active node path | Mermaid diagram string |
| Run paths | Computes the folder and file paths of a run from one source (REQ-5, REQ-15) | `rootDir`, `runId`, `step`, `nodeId`, `attempt` | `RunPaths`, `DispatchDirs`, handoff file path |
| Journal writer | Appends typed records to `record/journal.jsonl` with a 15-second timeout and record limits (REQ-1, REQ-17, NFR-1, NFR-3) | `KnownJournalRecord` | line in `record/journal.jsonl`, or `record-rejected` / `records-truncated` marker |
| Handoff recorder | Writes the handoff file for a script node, hashes the handoff file of any leaf attempt, and emits the `handoff` record (REQ-15) | `NodeResult`, handoff file path | file in `record/handoff/`, `handoff` record |
| Node API (`checkInArtifact`, `log`) | Copies checked-in files into `record/artifacts/`, hashes them, and appends `artifacts` and `log` records in the engine process (REQ-7, REQ-14, REQ-17, NFR-2, NFR-4) | source path or log level and message, `DispatchInfo` | file in `record/artifacts/`, `artifacts` record, `log` record, or `record-rejected` marker |
| Usage recorder | Reads token counts and dollar price from an agent runner and emits one `agent-usage` record when the run moves on (REQ-16) | `AgentUsage` from runner | `agent-usage` record |
| Journal reader and folds | Reads `journal.jsonl` into typed and raw records and folds run state and report data from the run folder alone (REQ-8, REQ-10) | journal content | `ParsedJournal`, `JournalDigest`, `ReportDigest` |
| Process files | Writes `process/pid` in one step after module load, copies stdout and stderr into `process/log`, and reads git state for the run header (REQ-4, REQ-5) | process output, boot id, workflow dir | `process/pid`, `process/log`, source commit and dirty flag |

Connections:

- `runCmd`, `startCmd` and `workerCmd` call Process files to copy output into `process/log`, write `process/pid`, and read the git state.
- `renderCmd` calls Workflow shape mapper on `WorkflowDef`, passes `WorkflowShape` to Shape diagram renderer, and writes the Mermaid string to standard output.
- `run()` calls Workflow shape mapper and passes `WorkflowShape` and the git state to Journal writer in the `workflow-start` record.
- `run()` calls Run paths for each dispatch and puts `DispatchDirs` on `DispatchInfo` for agent runners and script nodes.
- Agent runners read the handoff path from `DispatchInfo.dirs`, write the agent handoff file, and return `NodeResult` and optional `AgentUsage` to `run()`.
- `run()` calls Handoff recorder at the end of a leaf attempt. Handoff recorder writes the script handoff file, computes `FileRef`, and calls Journal writer.
- A script node calls Node API (`checkInArtifact` and `log`) with `DispatchInfo`. Node API copies files to `record/artifacts/` and calls Journal writer.
- `run()` calls Usage recorder when the run moves on from an agent node. Usage recorder passes the `agent-usage` record to Journal writer.
- Journal reader and folds read `record/journal.jsonl` through `parseJournal` and return `JournalDigest`, `ReportDigest` and `WorkflowShape` to `statusCmd`, `monitorCmd`, `reportCmd` and outside kit consumers.

```mermaid
flowchart TD
    subgraph core["darkf/src/core"]
        subgraph core_model["domain.model"]
            REC["RecordType and JournalRecord types (new)"]
            SHAPE["WorkflowShape (new)"]
            FREF["FileRef (new)"]
            DINFO["DispatchInfo and DispatchDirs"]
            WDEF["WorkflowDef and StateDef"]
            ARUN["AgentRunner and AgentUsage"]
        end
        subgraph core_service["domain.service"]
            SHMAP["toWorkflowShape (new)"]
            PARSE["parseJournal (new)"]
            PATHS["runPaths and dispatchDirs (new)"]
            MERM["renderMermaid and renderActive"]
        end
    end
    subgraph engine["darkf/src/engine"]
        subgraph eng_service["domain.service"]
            RUN["run() loop"]
            ROPT["RunOptions"]
            HREC["Handoff recorder (new)"]
            UCOL["Usage recorder (new)"]
        end
        subgraph eng_out["adapter.outbound"]
            JW["Journal writer"]
        end
    end
    subgraph kit["darkf/src/kit"]
        subgraph kit_service["domain.service"]
            FOLD["foldJournal and foldReport"]
            SHREN["renderShapeMermaid (new)"]
            NAPI["checkInArtifact and log (new)"]
            REG["registry.ts path functions"]
            HND["agents/handoff.ts"]
        end
        subgraph kit_out["adapter.outbound"]
            OC["opencodeRunner"]
            CC["claudeCodeRunner"]
        end
    end
    subgraph cli["darkf/src/cli"]
        subgraph cli_in["adapter.inbound"]
            CMDS["runCmd, startCmd, workerCmd, renderCmd, statusCmd, monitorCmd, reportCmd"]
        end
        subgraph cli_out["adapter.outbound"]
            PROC["Process files and git source reader (new)"]
        end
    end
    subgraph disk[".darkf/run/runId"]
        PIDF["process/pid (new)"]
        LOGF["process/log (new)"]
        OLDREADY["ready (deleted)"]
        OLDWLOG["worker.log (deleted)"]
        OLDMMD["last-run.mmd (deleted)"]
        OLDUSG["usage/ (deleted)"]
        JRN["record/journal.jsonl"]
        HF["record/handoff/"]
        ART["record/artifacts/ (new)"]
        WS["workspace/ (new)"]
    end

    CMDS -->|"workflow dir"| PROC
    PROC -->|"pid, startedAt, bootId"| PIDF
    PROC -->|"tagged stdout and stderr"| LOGF
    PROC -->|"source commit, dirty, remote"| ROPT
    CMDS -->|"WorkflowDef"| SHMAP
    SHMAP -->|"WorkflowShape"| SHREN
    SHREN -->|"Mermaid diagram"| MERM
    CMDS -->|"RunOptions"| RUN
    ROPT -->|"options"| RUN
    WDEF -->|"states"| SHMAP
    RUN -->|"WorkflowDef"| SHMAP
    SHMAP -->|"WorkflowShape"| REC
    FREF -->|"file data"| REC
    RUN -->|"rootDir, runId, step, attempt"| PATHS
    PATHS -->|"DispatchDirs"| DINFO
    PATHS -->|"process and record paths"| REG
    PATHS -->|"handoff file path"| HND
    DINFO -->|"dirs, step, attempt"| OC
    DINFO -->|"dirs, step, attempt"| CC
    HND -->|"prompt and handoff path"| OC
    HND -->|"prompt and handoff path"| CC
    OC -->|"handoff JSON"| HF
    CC -->|"handoff JSON"| HF
    OC -->|"NodeResult, AgentUsage"| ARUN
    CC -->|"NodeResult, AgentUsage"| ARUN
    ARUN -->|"NodeResult, AgentUsage"| RUN
    RUN -->|"NodeResult, handoff path"| HREC
    HREC -->|"script handoff JSON"| HF
    HREC -->|"HandoffBody with FileRef"| JW
    RUN -->|"AgentUsage"| UCOL
    UCOL -->|"AgentUsageBody"| JW
    NAPI -->|"copied artifact file"| ART
    NAPI -->|"ArtifactsBody, LogBody, RecordRejectedBody"| JW
    RUN -->|"lifecycle and heartbeat records"| JW
    JW -->|"JSONL lines"| JRN
    JRN -->|"journal lines"| PARSE
    PARSE -->|"ParsedJournal"| FOLD
    FOLD -->|"JournalDigest, ReportDigest"| CMDS
```

## Domain Types

### `darkf/src/core` owns

Module `darkf/src/core` owns the record registry, the workflow shape, the run path types and the dispatch types. Modules `darkf/src/engine`, `darkf/src/kit` and `darkf/src/cli` read them. `darkf/src/core` depends on no other module.

```ts
// 1. Envelope and tick

export interface WorkflowTick { // new
  at: number;
  path: string[];
  step: number;
  attempt: number;
}

export interface JournalRecord<T extends RecordType = RecordType, B = undefined> { // new
  type: T;
  tick: WorkflowTick;
  body?: B;
}

// 2. Shared types

export interface FileRef { // new
  path: string;
  sha256: string;
  bytes: number;
  mediaType: string;
}

export enum CrashKind { // new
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

export type RejectReason = // new
  | "write-timeout"
  | "file-missing"
  | "file-too-large"
  | "invalid-record";

export interface WorkflowShape { // new
  start: string;
  nodes: ShapeNode[];
}

export interface ShapeNode { // new
  id: string;
  title: string;
  kind: "agent" | "script" | "composite";
  parent?: string;
  initial?: string;
  transitions: ShapeTransition[];
}

export interface ShapeTransition { // new
  event?: string;
  target: string;
}

// 3. Record bodies

export const JOURNAL_FORMAT_VERSION = 1; // new

export interface WorkflowStartBody { // new
  formatVersion: number;
  runId: string;
  pid: number;
  message?: string;
  repositoryRemote?: string;
  source: { commit?: string; dirty: boolean };
  shape: WorkflowShape;
}

export interface NodeStartedBody { // new
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
}

export interface NodeNudgeBody { // new
  nudgeAttempt: number;
  reason: CrashKind;
}

export interface OutcomeBody { // new
  event?: string;
  agentSessionId?: string;
}

export interface NodeCrashedBody { // new
  reason: CrashKind;
  text?: string;
}

export interface HeartbeatBody { // new
  agentStepCount?: number;
  agentIdleMs?: number;
}

export interface WaitMarkerBody { // new
  probe: number;
  nextAttemptAt: number;
  waitedMs: number;
}

export interface RunEndBody { // new
  outcome: "succeeded" | "failed" | "crashed";
  event?: string;
  reason?: CrashKind;
}

export interface HandoffBody { // new
  file: FileRef;
}

export interface AgentUsage { // changed: moved from kit/agents/claude-code.ts to core and normalized
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  costUsd?: number;
}

export type AgentUsageBody = AgentUsage; // new

export interface ArtifactsBody { // new
  files: FileRef[];
}

export type LogLevel = "debug" | "info" | "warn" | "error"; // new

export interface LogBody { // new
  level: LogLevel;
  message: string;
}

export interface RecordRejectedBody { // new
  reason: RejectReason;
  path?: string;
}

export interface RecordsTruncatedBody { // new
  limit: "visit" | "run";
  discarded: number;
}

// 4. RecordType registry and body table

export enum RecordType { // new
  WorkflowStart    = "workflow-start",
  NodeNudge        = "node-nudge",
  NodeStarted      = "node-started",
  NodeSucceeded    = "node-succeeded",
  NodeFailed       = "node-failed",
  NodeCrashed      = "node-crashed",
  Handoff          = "handoff",
  AgentUsage       = "agent-usage",
  Artifacts        = "artifacts",
  Log              = "log",
  Heartbeat        = "heartbeat",
  RecordRejected   = "record-rejected",
  RecordsTruncated = "records-truncated",
  WaitMarker       = "wait-marker",
  RunEnd           = "run-end",
}

export interface BodyFor { // new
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
  [RecordType.WaitMarker]: WaitMarkerBody;
  [RecordType.RunEnd]: RunEndBody;
}

export type KnownJournalRecord = { // new
  [T in RecordType]: JournalRecord<T, BodyFor[T]>;
}[RecordType];

export interface RawRecord { // new
  type: string;
  tick: WorkflowTick;
  body?: unknown;
}

export type ParsedRecord = KnownJournalRecord | RawRecord; // new

export interface ParsedJournal { // new
  formatVersion?: number;
  start?: JournalRecord<RecordType.WorkflowStart, WorkflowStartBody>;
  records: ParsedRecord[];
}

// 5. Run paths and dispatch info

export interface RunPaths { // new
  runDir: string;
  processDir: string;
  pidFile: string;
  logFile: string;
  recordDir: string;
  journalFile: string;
  handoffDir: string;
  artifactsDir: string;
  workspaceDir: string;
}

export interface DispatchDirs { // new
  handoffFile: string;
  artifactsDir: string;
  workspaceDir: string;
}

export interface BaseLeafDef { // changed: optional title
  title?: string;
  /* existing fields */
}

export interface CompositeStateDef { // changed: optional title
  title?: string;
  /* existing fields */
}

export interface DispatchInfo { // changed: adds path and dirs
  /* existing fields: runId, validEvents, hasFallback, attempt, agentSessionId, previousFailure, step, rootDir */
  path: string[];
  dirs: DispatchDirs;
}

export interface NodeResult { // changed: optional usage from agent runners
  event?: string;
  output?: unknown;
  agentSessionId?: string;
  usage?: AgentUsage;
}
```

- **`RecordType` and `BodyFor`.** Every line in `record/journal.jsonl` carries a `type` from `RecordType` and a body typed by `BodyFor` (REQ-1). Only a release of darkf adds an entry to `RecordType` (REQ-1).
- **`JournalRecord` and `WorkflowTick`.** Every journal line uses one envelope with `type`, `tick` and optional `body` (REQ-2). `tick` carries `at` (time in ms), `path` (enclosing composites plus the node id), `step` (leaf visit counter, `0` for run-level records) and `attempt` (`0` for run-level records, `1..N` for node attempts) (REQ-2). Only `workflow-start` in line 1 holds `runId` and `formatVersion` in its body (REQ-2).
- **`ParsedRecord` and `ParsedJournal`.** `parseJournal` parses known types as `KnownJournalRecord` and keeps any line with an unknown `type` as a `RawRecord` with `type` and `tick` kept and `body` skipped (REQ-10).
- **Lifecycle bodies.** `WorkflowStartBody`, `NodeStartedBody`, `NodeNudgeBody`, `OutcomeBody`, `NodeCrashedBody`, `HeartbeatBody`, `WaitMarkerBody` and `RunEndBody` are flat bodies that compose `FileRef`, `WorkflowShape` and `CrashKind` (REQ-3). `NodeCrashedBody.text` holds at most 512 bytes of crash detail, cut at a UTF-8 boundary (REQ-3). `RunEndBody` records the outcome of the run (`succeeded`, `failed` or `crashed`) when the run ends (REQ-3).
- **`WorkflowShape`, `ShapeNode` and `ShapeTransition`.** `toWorkflowShape(workflow)` maps `WorkflowDef` to `WorkflowShape` without prompts, script file paths, model pins or check functions (REQ-4). Each `ShapeNode` holds `id`, `title` (or `id` when `def.title` is absent), `kind`, optional `parent`, optional `initial` for a composite, and `transitions` for a leaf (REQ-4).
- **`FileRef`.** Every file reference in `handoff` and `artifacts` records holds `path` (from `.darkf/run/<runId>/`), `sha256`, `bytes` and `mediaType` (REQ-7, REQ-15).
- **`AgentUsage` and `AgentUsageBody`.** `AgentUsage` holds `inputTokens`, `outputTokens`, optional `cachedInputTokens` and optional `costUsd` inline in the `agent-usage` record body, with no external usage file (REQ-16).
- **`RunPaths` and `DispatchDirs`.** `runPaths(rootDir, runId)` and `dispatchDirs(rootDir, runId, step, nodeId, attempt)` are the single source of paths under `.darkf/run/<runId>/` (REQ-5, REQ-15). Step numbers are zero-padded to 5 digits (`00001-<nodeId>.<attempt>.json`) (REQ-15).

### `darkf/src/engine` owns

Module `darkf/src/engine` owns `RunOptions` and the active journal session for in-process kit functions. Module `darkf/src/cli` and `darkf/src/kit` read it. `darkf/src/engine` depends only on `darkf/src/core`.

```ts
export interface RunSourceInfo { // new
  message?: string;
  repositoryRemote?: string;
  commit?: string;
  dirty: boolean;
}

export interface RunOptions { // changed: adds sourceInfo
  /* existing fields */
  sourceInfo?: RunSourceInfo;
}
```

- **`RunSourceInfo` on `RunOptions`.** The CLI passes git commit, dirty state, clean remote URL and run message into `run()` so `run()` writes `workflow-start` as line 1 before registry build and workflow checks (REQ-2, REQ-4).

### `darkf/src/kit` owns

Module `darkf/src/kit` owns the node API (`checkInArtifact`, `log`), the shape diagram renderer, the journal folds (`JournalDigest`, `ReportDigest`) and the pid file payload. Module `darkf/src/cli` and outside consumers read it. `darkf/src/kit` depends on `darkf/src/core` and `darkf/src/engine`.

```ts
export interface ProcessPidRecord { // new
  pid: number;
  startedAt: number;
  bootId?: string;
}

export interface JournalDigest { // changed: derived from journal records alone
  runId?: string;
  formatVersion?: number;
  message?: string;
  source?: { commit?: string; dirty: boolean; repositoryRemote?: string };
  shape?: WorkflowShape;
  outcome?: "succeeded" | "failed" | "crashed";
  current: {
    state: string;
    path: string[];
    step: number;
    attempt: number;
    phase: "running" | "succeeded" | "failed" | "crashed";
    startedAt?: number;
    lastHeartbeat?: number;
    agentSessionId?: string;
    runner?: string;
    runnerKind?: AgentRunnerKind;
    agentStepCount?: number;
    agentIdleMs?: number;
    nudgeAttempt?: number;
    nudgeReason?: CrashKind;
    limitBackoff?: { probe: number; nextAttemptAt: number; waitedMs: number };
  } | null;
  crash?: { attempt: number; reason: CrashKind; text?: string };
  visits: Record<string, number>;
  attempts: Record<string, number>;
  runtimeMs: number | null;
  hasBegin: boolean;
  hasEnd: boolean;
}

export interface ReportUsageSummary { // new
  dispatches: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costUsd: number | null;
}

export interface ReportDigest { // changed: folds agent-usage records from the journal
  runId?: string;
  message?: string;
  spanMs: number;
  dispatches: ReportDispatch[];
  visits: Record<string, number>;
  crashReasons: string[];
  usage: ReportUsageSummary | null;
}
```

- **`ProcessPidRecord`.** Written in one step to `process/pid` once the workflow module loads, with `pid`, `startedAt` and `bootId` (REQ-5).
- **`JournalDigest` and `ReportDigest`.** Folded from `record/journal.jsonl` alone without `workflow.ts` or `.darkf/registry/<runId>.json` (REQ-8, REQ-16).

## Storage

This part covers REQ-5, REQ-7, REQ-15 and REQ-16.

- `.darkf/` holds only `registry/<runId>.json` and `run/<runId>/` (REQ-5).
- Each run folder `.darkf/run/<runId>/` holds only three folders: `process/`, `record/` and `workspace/` (REQ-5).
- `process/pid` holds the JSON `ProcessPidRecord` (`pid`, `startedAt`, `bootId`) and replaces `.darkf/run/<runId>/ready` (REQ-5).
- `process/log` holds the tagged stdout and stderr output (`out <timestamp> <line>` and `err <timestamp> <line>`) with ANSI codes removed, in both foreground (`darkf run`) and detached (`darkf start`) runs, and replaces `.darkf/run/<runId>/worker.log` (REQ-5).
- `record/journal.jsonl` holds one `JournalRecord` JSON object per line (REQ-1, REQ-2).
- `record/handoff/<step>-<nodeId>.<attempt>.json` holds the JSON `NodeResult` for each leaf attempt, with `<step>` zero-padded to 5 digits (REQ-15).
- `record/artifacts/<step>-<nodeId>.<attempt>/<filename>` holds files that `checkInArtifact` copies during that attempt (REQ-7).
- `workspace/` holds working files of the workflow. The engine creates the folder and never reads or hashes it (REQ-5).
- The design removes `.darkf/run/<runId>/usage/` and `<workflowDir>/.darkf/last-run.mmd`. `agent-usage` records live in `record/journal.jsonl`, and diagrams render to standard output (REQ-11, REQ-16).
- No data migration: the system does not read old run folders (NG-6).
- Rollout order: the layout, the record registry and the readers ship in one release.

#### Field Classification (non-plain storage only)

| Field | Authored (stored) | Derived (recomputed) | Stored in |
|---|---|---|---|
| `WorkflowStartBody.formatVersion`, `runId`, `pid`, `message`, `repositoryRemote`, `source` | yes | no | `record/journal.jsonl` line 1 (`workflow-start`) |
| `WorkflowStartBody.shape` | yes | yes | computed by `toWorkflowShape(workflow)` at run start and stored in `record/journal.jsonl` line 1 |
| `WorkflowTick.at`, `path`, `step`, `attempt` | yes | no | `record/journal.jsonl` every line (`tick`) |
| `FileRef.path`, `sha256`, `bytes`, `mediaType` | yes | yes | computed from the file in `record/handoff/` or `record/artifacts/` at write time and stored in `handoff` or `artifacts` record |
| Handoff `{ event, output, agentSessionId }` | yes | no | `record/handoff/<step>-<nodeId>.<attempt>.json` |
| Checked-in artifact content | yes | no | `record/artifacts/<step>-<nodeId>.<attempt>/<filename>` |
| `AgentUsageBody` (`inputTokens`, `outputTokens`, `cachedInputTokens`, `costUsd`) | yes | no | `record/journal.jsonl` (`agent-usage` record) |
| `LogBody` (`level`, `message`) | yes | no | `record/journal.jsonl` (`log` record) |
| `JournalDigest` and `ReportDigest` fields | no | yes | recomputed from `record/journal.jsonl` by `foldJournal` and `foldReport` |

#### Data Lifecycle

No delete path, so lifecycle is N/A. `docs/adr/0001-data-lifecycle.md` does not exist in this repository, and a future `darkf clean` command owns retention and removal of run files (NG-5).

## Core Logic

### 1. Mapping `WorkflowDef` to `WorkflowShape` and drawing diagrams (`darkf/src/core` and `darkf/src/kit`)

This rule serves REQ-4, REQ-8 and REQ-11. `darkf/src/core/graph.ts` owns `toWorkflowShape`, and `darkf/src/kit` (re-exporting `darkf/src/core/mermaid.ts`) owns `renderShapeMermaid`.

**Steps:**
1. Walk `workflow.states` depth-first and pass the enclosing composite id as `parent`.
2. For each composite state `(id, def)`, push a `ShapeNode` with `id`, `title: def.title ?? id`, `kind: "composite"`, optional `parent`, `initial: def.initial` and `transitions: []`, then walk `def.states` with `parent = id`.
3. For each leaf state `(id, def)`, collect `transitions`: one `{ event, target }` per entry in `def.on`, followed by `{ target: def.next }` when `def.next` exists. Push a `ShapeNode` with `id`, `title: def.title ?? id`, `kind: def.type`, optional `parent` and `transitions`.
4. Return `{ start: workflow.initial, nodes }`.
5. `renderShapeMermaid(shape, activePath?)` renders `stateDiagram-v2` from `WorkflowShape` alone, mapping `DONE` (`[*]`) to `[*]` and `FAILED` (`[-]`) to `FAILED : ✗ failed`, and sets `darkfActive` on the ids in `activePath` when given. `renderMermaid(workflow)` calls `renderShapeMermaid(toWorkflowShape(workflow))`.
6. `darkf render` prints `renderShapeMermaid(toWorkflowShape(workflow))` to standard output. `runCmd` no longer writes `<dir>/.darkf/last-run.mmd`.

### 2. Writing journal records with timeout and record limits (`darkf/src/engine`)

This rule serves REQ-1, REQ-2, REQ-3, REQ-17, NFR-1, NFR-2 and NFR-3. `darkf/src/engine/eventLog.ts` owns the journal writer.

**Steps:**
1. Group record types into three sets:
   - **Lifecycle and marker types (no count limit):** `workflow-start`, `node-started`, `node-nudge`, `node-succeeded`, `node-failed`, `node-crashed`, `wait-marker`, `run-end`, `record-rejected`, `records-truncated`.
   - **Counted engine types (with the NFR-3 limit):** `heartbeat`, `agent-usage`, `artifacts`, `handoff`.
   - **Log type (no count limit in NFR-3, with the 512-byte NFR-2 limit):** `log`.
2. Keep `visitCount` (set to `0` on each `node-started` with `attempt === 1`) and `runCount` for the counted engine types.
3. To keep higher-priority optional records when a visit reaches 496 records or a run reaches 9,996 records, hold the last 4 slots of the visit budget (`496..500`) and the last 4 slots of the run budget (`9996..10000`) in discard priority order (`heartbeat` drops first at 496 / 9996, `agent-usage` drops at 497 / 9997, `artifacts` drops at 498 / 9998, `handoff` drops at 499 / 9999, and all counted types drop at 500 / 10000).
4. When a limit drops a counted record, add 1 to `visitDiscarded` or `runDiscarded`. Before the writer writes the terminal record of a visit (`node-succeeded`, `node-failed`, `node-crashed`) or when `visitDiscarded > 0` at visit end, write one `records-truncated` record with `{ limit: "visit", discarded: visitDiscarded }`. Before the writer writes `run-end`, if `runDiscarded > 0`, write one `records-truncated` record with `{ limit: "run", discarded: runDiscarded }`.
5. Serialize each record as one JSON line `${JSON.stringify(record)}\n` and write it with a 15,000 ms timeout (`NFR-1`).
6. If the write fails or takes more than 15,000 ms, stop the write, return to the engine loop without an error, and make one best-effort append of a `record-rejected` record with `{ reason: "write-timeout" }` (or `{ reason: "invalid-record" }` on serialization failure).

**Formula:**
```text
visitLimit = 500
runLimit   = 10000
threshold(heartbeat)   = { visit: 496, run: 9996 }
threshold(agent-usage) = { visit: 497, run: 9997 }
threshold(artifacts)   = { visit: 498, run: 9998 }
threshold(handoff)     = { visit: 500, run: 10000 }
```

**Example:**
In step 3, a visit emits 496 `heartbeat` records (`visitCount = 496`). The writer discards the next `heartbeat` (`visitDiscarded = 1`), while the `artifacts`, `handoff` and `agent-usage` records of the attempt still fit in slots 497, 498 and 499. At visit end, the writer emits `records-truncated` with `{ limit: "visit", discarded: 1 }` and then `node-succeeded`.

### 3. Node lifecycle, handoff recording and agent usage (`darkf/src/engine` and `darkf/src/kit`)

This rule serves REQ-2, REQ-3, REQ-15, REQ-16 and REQ-17. `darkf/src/engine/run.ts` owns the lifecycle sequence.

**Steps:**
1. At the start of `run()`, create `.darkf/run/<runId>/process/`, `record/handoff/`, `record/artifacts/` and `workspace/`.
2. Write line 1: `workflow-start` with `tick: { at: Date.now(), path: ["[*]"], step: 0, attempt: 0 }` and `body: { formatVersion: 1, runId, pid: process.pid, message, repositoryRemote, source, shape: toWorkflowShape(workflow) }`.
3. If `buildRegistry` or `validateWorkflow` fails, write `node-crashed` at `step: 0, attempt: 0` with `reason: CrashKind.DuplicateId` or `CrashKind.InvalidWorkflow`, followed by `run-end` with `{ outcome: "crashed", reason }`, and return.
4. For each leaf visit, add 1 to `step` (`1, 2, ...`). Build `path = [...scopePath, current]`.
5. For each attempt (`1..maxAttempts`), compute `dirs = dispatchDirs(rootDir, runId, step, current, attempt)` and write `node-started` with `tick: { at, path, step, attempt }` and `body: { runner, runnerKind, agentSessionId }`.
6. While the dispatch is open, write `heartbeat` records every `heartbeatMs` with `tick: { at, path, step, attempt }` and `body: { agentStepCount, agentIdleMs }`.
7. When an attempt sends an in-session nudge, write `node-nudge` with `tick: { at, path, step, attempt }` and `body: { nudgeAttempt, reason }` instead of a new `node-started`.
8. When an attempt hits `usage-limit` and waits, write `wait-marker` with `tick: { at, path, step, attempt }` and `body: { probe, nextAttemptAt, waitedMs }`, and continue to write `heartbeat` records during the wait. When the wait ends, re-enter the dispatch with the same `attempt` and open no new visit.
9. When a dispatch returns a well-formed `NodeResult` that passes `outputType`, `validate` and `resolveTarget`:
   - For a script node, serialize `{ event: result.event, output: result.output }` to `dirs.handoffFile`.
   - For an agent node, check that `dirs.handoffFile` exists on disk.
   - Compute `sha256` and `bytes` of `dirs.handoffFile` with media type `"application/json"` and write a `handoff` record with `{ file: FileRef }`. If the file does not exist, write `record-rejected` with `{ reason: "file-missing", path }`.
   - For an agent node, if the runner gives `result.usage`, write an `agent-usage` record with `result.usage`.
   - Write `node-succeeded` with `{ event: result.event, agentSessionId }`.
10. When an attempt uses all retries or fails without a nudge, if an agent wrote `dirs.handoffFile`, record its `handoff` record. If it is an agent node with usage, write `agent-usage`. On the last failed attempt, write `node-crashed` with `{ reason: crashReason.kind, text }` (where `text` is the error detail cut to 512 UTF-8 bytes), then write `run-end` at `tick: { at, path: ["[*]"], step, attempt: 0 }` with `{ outcome: "crashed", reason: crashReason.kind }`.
11. When `nextTarget === DONE`, write `run-end` at `tick: { at, path: ["[*]"], step, attempt: 0 }` with `{ outcome: "succeeded", event: result.event }`.
12. When `nextTarget === FAILED`, write `node-failed` on the current leaf (or record the transition to `[-]`) and write `run-end` at `tick: { at, path: ["[-]"], step, attempt: 0 }` with `{ outcome: "failed", event: result.event }`.

### 4. Artifact check-in and node log records (`darkf/src/kit`)

This rule serves REQ-7, REQ-14, REQ-17, NFR-2 and NFR-4. `darkf/src/kit` owns `checkInArtifact` and `log`.

**Steps:**
1. `checkInArtifact(info: DispatchInfo, sourcePath: string, name?: string)`:
   - Resolve `sourcePath` and follow symlinks with `statSync`. If the file does not exist or `statSync` fails, emit `record-rejected` with `{ reason: "file-missing", path: sourcePath }` to the active journal writer and return an error to the script.
   - Check `stat.size`. If `stat.size > 10 * 1024 * 1024` (10 MB), do not copy the file. Emit `record-rejected` with `{ reason: "file-too-large", path: sourcePath }` to the active journal writer and return `{ recorded: false, reason: "file-too-large" }`.
   - Copy the file into `join(info.dirs.artifactsDir, name ?? basename(sourcePath))`.
   - Compute SHA-256, byte length and media type (`application/json` for `.json`, `text/markdown` for `.md`, `text/plain` for other text files, `application/octet-stream` otherwise).
   - Emit an `artifacts` record with `tick: { at: Date.now(), path: info.path, step: info.step, attempt: info.attempt }` and `body: { files: [fileRef] }`.
2. `log(info: DispatchInfo, level: LogLevel, message: string)`:
   - Turn `message` into UTF-8 bytes. If `bytes.length > 512`, cut at `512`, step back past any split UTF-8 code point bytes (`(b & 0xc0) === 0x80`), and turn the bytes back into a string.
   - Emit a `log` record with `tick: { at: Date.now(), path: info.path, step: info.step, attempt: info.attempt }` and `body: { level, message: truncated }` directly through the active journal writer in the engine process.

### 5. Process files and git source reader (`darkf/src/cli`)

This rule serves REQ-4 and REQ-5. `darkf/src/cli` owns process setup.

**Steps:**
1. Before running a workflow in `runCmd` or `workerCmd`, create `.darkf/run/<runId>/process/` and open `process/log` for writes.
2. Intercept `process.stdout.write` and `process.stderr.write` (and point child worker output in `startCmd` to `process/log`) so every line written to stdout or stderr also writes `<tag> <isoTimestamp> <strippedLine>\n` to `process/log`, where `<tag>` is `out` or `err` and the writer removes ANSI codes (`/\x1b\[[0-9;]*[a-zA-Z]/g`).
3. In `runCmd` and `workerCmd`, after `loadWorkflow(dir)` finishes, write `process/pid` in one step (write to `process/pid.tmp` and `renameSync` to `process/pid`) with `{ pid: process.pid, startedAt: Date.now(), bootId: currentBootId() }`.
4. In `startCmd`, poll for `process/pid` instead of `ready`, and on worker failure before `process/pid` exists, read the last lines from `process/log` instead of `worker.log`.
5. Read git state from `rootDir`:
   - `git rev-parse HEAD` for `source.commit` (absent if git fails).
   - `git status --porcelain` for `source.dirty` (`true` if non-empty or if git fails).
   - `git config --get remote.origin.url` with user credentials removed (`url.replace(/\/\/[^@/]+@/, "//")`) for `repositoryRemote`.

### 6. Folding the journal from the run folder alone (`darkf/src/core` and `darkf/src/kit`)

This rule serves REQ-3, REQ-8, REQ-10 and REQ-16. `darkf/src/core/journal.ts` owns `parseJournal`, and `darkf/src/kit/status.ts` owns `foldJournal` and `foldReport`.

**Steps:**
1. `parseJournal(text)` splits `text` by `\n`, skips empty or torn last lines, parses each JSON object, checks that `tick` is an object and `type` is a string, and checks whether `RecordType` holds `type`.
2. Known types produce `KnownJournalRecord`. If the first record is `workflow-start`, store it on `ParsedJournal.start` and copy `body.formatVersion` to `ParsedJournal.formatVersion`. Unknown `type` strings become `{ type: raw.type, tick: raw.tick }` (`RawRecord`) without `body` (REQ-10).
3. `foldJournal(journalText)` reads `ParsedJournal`:
   - Sets `hasBegin = true`, `runId`, `formatVersion`, `message`, `source` and `shape` from `workflow-start`.
   - Tracks the open visit with the key `${tick.path.join(">")}|${tick.step}`.
   - On `node-started`: if the visit key is new, adds 1 to `visits[nodeId]`. Sets `attempts[nodeId] = tick.attempt` and sets `current` to `phase: "running"`, `startedAt: tick.at`, `lastHeartbeat: tick.at`, `runner`, `runnerKind`, `agentSessionId`.
   - On `heartbeat`: sets `current.lastHeartbeat = tick.at`, `agentStepCount`, `agentIdleMs` without opening a new visit.
   - On `node-nudge`: sets `current.lastHeartbeat = tick.at`, `nudgeAttempt`, `nudgeReason` without opening a new visit.
   - On `wait-marker`: sets `current.lastHeartbeat = tick.at`, `limitBackoff: body` without opening a new visit.
   - On `node-succeeded`, `node-failed`, `node-crashed`: sets `current.phase` and records `crash` on `node-crashed`.
   - On `run-end`: sets `hasEnd = true` and `outcome = body.outcome`.
   - Computes `runtimeMs = lastRecord.tick.at - firstRecord.tick.at`.
4. `foldReport(journalText)` folds each `(step, attempt)` pair from `node-started` to `node-succeeded` / `node-failed` / `node-crashed` into `ReportDispatch`, and sums all `agent-usage` records in the journal into `ReportDigest.usage` (REQ-16).

### 7. Move onto built specs

This feature maps onto 8 built specs and adds a `## Superseded by journal` part to each spec file (REQ-9):

- **`agent-handoff`**: `handoffPath` moves from `.darkf/run/<runId>/handoff/<4-digit-step>-<nodeId>.json` to `.darkf/run/<runId>/record/handoff/<5-digit-step>-<nodeId>.<attempt>.json`. The engine also writes handoff files for script nodes and emits a `handoff` record with a `FileRef` (REQ-15). This spec removes `usagePath` and moves usage to `agent-usage` journal records (REQ-16).
- **`registry-lifecycle`**: `pidPath` (`.darkf/run/<runId>/process/pid`) holding `{ pid, startedAt, bootId }` supersedes `readyPath` (`.darkf/run/<runId>/ready`). `processLogPath` (`.darkf/run/<runId>/process/log`) holding tagged `out`/`err` lines for both `run` and `start` supersedes `workerLogPath` (`.darkf/run/<runId>/worker.log`) (REQ-5).
- **`detached-run-monitor`**: `workflow-start` (line 1) replaces the `DONE`-tagged `NodeEvent` start line, and `run-end` (last line when a run ends) supersedes the `DONE`-tagged `NodeEvent` end line (REQ-2, REQ-3). `status`, `monitor` and `report` can also fold a run directly from `.darkf/run/<runId>/` without a registry entry (REQ-8).
- **`live-runtime`**: Heartbeats change from `phase: "running"` `NodeEvent` lines to dedicated `heartbeat` records that refresh the open visit (REQ-3).
- **`agent-liveness`**: `agentStepCount` and `agentIdleMs` move onto `HeartbeatBody` of the `heartbeat` record (REQ-3).
- **`usage-limit-backoff` REQ-2 and REQ-5**: The `wait-marker` record (`WaitMarkerBody`) supersedes waiting heartbeats with `limitBackoff` on `NodeStatus`, and refreshes the open visit without opening a new visit (REQ-3).
- **`failed-terminal`**: `node-failed` on the leaf and `run-end` with `outcome: "failed"` at `path: ["[-]"]` replace the terminal `FAILED` `NodeEvent` (REQ-3).
- **`output-validation`**: Output checks (`outputType` and `validate`) run before the engine hashes the handoff file and writes the `handoff` record. A failed check emits `node-nudge` (REQ-3, REQ-15).

## Call Tree (Before/After)

The dispatch and end flow in `run()` changes where the engine writes files and journal lines, and adds a 15-second timeout boundary around every journal write.

### Leaf dispatch and journal write (BEFORE)

```mermaid
flowchart TD
    A["run()<br>darkf/src/engine/run.ts:116<br>no transaction"]
    B["emit(succeeded, DONE)<br>darkf/src/engine/run.ts:151<br>DB write: sync file append to .darkf/run/runId/journal.jsonl<br>no timeout"]
    C["emit(runningStatus)<br>darkf/src/engine/run.ts:288<br>DB write: sync file append<br>no timeout"]
    D["opencodeRunner.run / claudeCodeRunner.run / scriptRunner.run<br>darkf/src/engine/run.ts:302<br>external call: writes .darkf/run/runId/handoff/0001-node.json and usage/0001-node.json<br>per-attempt timeout open"]
    E["emit(succeeded, result)<br>darkf/src/engine/run.ts:446<br>DB write: sync file append with full result.output inline<br>no timeout"]
    F["createJsonlEventLogger<br>darkf/src/engine/eventLog.ts:12<br>DB write: appendFileSync<br>unbounded wait"]
    A -->|"1"| B
    A -->|"2"| C
    C -->|"3"| D
    D -->|"4"| E
    E -->|"5"| F
```

Before this change, `emit()` appends the full `NodeResult.output` inline with `appendFileSync` and no write timeout, script nodes write no handoff file, and `claudeCodeRunner` writes a separate file in `usage/`.

### Leaf dispatch and journal write (AFTER)

```mermaid
flowchart TD
    A["run()<br>darkf/src/engine/run.ts:116<br>no transaction"]
    B["journalWriter.write(workflow-start)<br>darkf/src/engine/eventLog.ts:12<br>DB write: record/journal.jsonl with shape and source<br>15 s write timeout"]
    C["journalWriter.write(node-started)<br>darkf/src/engine/run.ts:288<br>DB write: record/journal.jsonl<br>15 s write timeout"]
    D["opencodeRunner.run / claudeCodeRunner.run / scriptRunner.run<br>darkf/src/engine/run.ts:302<br>external call: agent writes record/handoff/00001-node.1.json, script calls checkInArtifact and log<br>per-attempt timeout open"]
    E["recordHandoff()<br>darkf/src/engine/run.ts:440<br>DB write: writes script handoff JSON, hashes record/handoff/00001-node.1.json, writes handoff record<br>15 s write timeout"]
    F["recordAgentUsage()<br>darkf/src/engine/run.ts:445<br>DB write: writes agent-usage record inline in record/journal.jsonl<br>15 s write timeout"]
    G["journalWriter.write(node-succeeded) and journalWriter.write(run-end)<br>darkf/src/engine/run.ts:450<br>DB write: flat outcome records with no inline output<br>15 s write timeout"]
    A -->|"1"| B
    B -->|"2"| C
    C -->|"3, crosses runner boundary with DispatchInfo.dirs"| D
    D -->|"4, after outputType and validate pass"| E
    E -->|"5"| F
    F -->|"6"| G
```

After this change, node output stays in `record/handoff/<step>-<node>.<attempt>.json`, `agent-usage` sits inline in the journal with no `usage/` folder, and every journal write runs with a 15-second timeout and the 500/10,000 record limits.

## Failure Behavior

| Condition | Result |
|---|---|
| A journal write takes longer than 15 seconds (NFR-1, REQ-17) | The writer stops the write, appends a `record-rejected` record with `reason: "write-timeout"`, and returns so the run continues with the same outcome. |
| `checkInArtifact` receives a file larger than 10 MB (NFR-4, REQ-17) | The helper skips copying the file, appends a `record-rejected` record with `reason: "file-too-large"` and the file path, and returns `{ recorded: false, reason: "file-too-large" }`. |
| `checkInArtifact` receives a missing path or a broken symlink (REQ-17) | The helper appends a `record-rejected` record with `reason: "file-missing"` and the file path, and returns an error to the script. |
| A visit passes 500 counted engine records or a run passes 10,000 (NFR-3) | The writer keeps all lifecycle records, drops optional records in the order `heartbeat`, `agent-usage`, `artifacts`, `handoff`, and writes one `records-truncated` record with the discarded count. |
| `log` receives a message longer than 512 UTF-8 bytes (NFR-2) | The function cuts the message at 512 bytes on a UTF-8 code point boundary and writes the `log` record. |
| `parseJournal` finds an unknown `type` string (REQ-10) | The reader returns the line as a `RawRecord` with `type` and `tick` and skips `body` without an error. |
| `parseJournal` finds a torn last JSON line | The reader skips the broken line and returns all earlier records. |
| `parseJournal` finds a higher `formatVersion` than `JOURNAL_FORMAT_VERSION` | The reader returns `formatVersion` and parses known records and raw records so the caller can print a version notice. |
| The workflow fails `buildRegistry` or `validateWorkflow` at run start (REQ-3, REQ-4) | `record/journal.jsonl` holds `workflow-start` on line 1, `node-crashed` on line 2, and `run-end` (`outcome: "crashed"`) on line 3. |
| The detached worker dies before `process/pid` exists (REQ-5) | `startCmd` times out or sees the dead PID, reads the last lines of `process/log`, writes `failed-start` to `.darkf/registry/<runId>.json`, and exits 1. |
| Git is absent or `rootDir` is not a git repository (REQ-4) | The CLI leaves out `source.commit` and `repositoryRemote` and sets `source.dirty` to `true`. |

Security facts:

- **Trust rules**: Treat agent handoff payloads, agent stdout, checked-in files and git remote URLs as not safe. Keep node output out of `record/journal.jsonl` and store only typed fields and `FileRef` hashes in the journal (REQ-1, REQ-7, REQ-15).
- **Input checks**: Check `NodeResult` through `isNodeResult`, `outputType` and `validate` before the engine records a visit as `node-succeeded`. Cut `LogBody.message` and `NodeCrashedBody.text` at 512 UTF-8 bytes (NFR-2). Limit checked-in artifacts to 10 MB (NFR-4).
- **Data rules**: Strip `user:password@` or `token@` credentials from `repositoryRemote` before the engine writes `workflow-start`. Copy checked-in symlinks as regular files into `record/artifacts/` and never write through a symlink. Never read `workspace/` from the engine (REQ-5).

## Delivery Order

1. `darkf/src/core`: Add `RecordType`, `BodyFor`, `JournalRecord`, `WorkflowTick`, `FileRef`, `CrashKind`, `WorkflowShape`, `toWorkflowShape`, `runPaths`, `dispatchDirs` and `parseJournal`. Update `renderMermaid` and `renderActive` to draw from `WorkflowShape`.
2. `darkf/src/engine`: Replace `createJsonlEventLogger` with the typed journal writer with the 15-second write timeout (NFR-1) and the 500/10,000 record limits (NFR-3). Update `run()` to emit `workflow-start`, `node-started`, `node-nudge`, `heartbeat`, `wait-marker`, `handoff`, `agent-usage`, `node-succeeded`, `node-failed`, `node-crashed` and `run-end`, and to write script handoff files.
3. `darkf/src/kit`: Add `checkInArtifact`, `log` (with 512-byte UTF-8 cut, NFR-2), and `renderShapeMermaid`. Update `handoffPath` to 5-digit steps and `.attempt.json` under `record/handoff/`, remove `usagePath`, and return `AgentUsage` from `claudeCodeRunner` and `opencodeRunner`. Update `registry.ts` and `status.ts` (`foldJournal`, `foldReport`) to use `process/pid`, `process/log` and `parseJournal` from the run folder alone. Export the new types and functions from `darkf/src/exports.ts` and raise the package version in `darkf/package.json`.
4. `darkf/src/cli` and `darkf-opencode-plugin`: Update `runCmd`, `startCmd`, `workerCmd`, `renderCmd`, `statusCmd`, `monitorCmd` and `reportCmd` to write `process/pid` and `process/log`, pass git source data into `run()`, remove the `last-run.mmd` write from `runCmd`, and read usage from `ReportDigest.usage`. Update `darkf-opencode-plugin` imports and tests to the new journal records.
5. Spec changes (REQ-9): Add the `journal` parts to `docs/specs/_built/agent-handoff/spec.md`, `registry-lifecycle/spec.md`, `detached-run-monitor/spec.md`, `live-runtime/spec.md`, `agent-liveness/spec.md`, `usage-limit-backoff/spec.md`, `failed-terminal/spec.md` and `output-validation/spec.md`.

All 5 steps ship in one release because `NG-6` drops old run folders and old journal lines without a fallback.

## Dependencies and Risks

- **`agent-handoff`, `registry-lifecycle`, `detached-run-monitor`, `live-runtime`, `agent-liveness`, `usage-limit-backoff`, `failed-terminal`, `output-validation`:** `journal` changes their file paths or record shapes and adds a part to each spec (REQ-9).
- **`darkf-opencode-plugin`:** The TUI package in this repository reads journals and run paths through `darkf/src/exports.ts` and `darkf/src/core`. Its tests and digest readers must change in the same release.
- **Risk of worker crash before `process/log` copy starts:** If `bun` fails before running `darkf/src/cli/index.ts`, the in-process stdout and stderr copy has not run yet. Mitigation: `startCmd` opens `process/log` in the parent process and passes the file handle as the child stdout and stderr before spawning `__worker`, so startup import failures still land in `process/log`.
- **Risk of test fixture changes:** Existing engine, kit, CLI and TUI tests check `NodeEvent` lines and `.darkf/run/<runId>/journal.jsonl`. Mitigation: change the path functions in `runPaths` and update the test checks with steps 1 to 4.
