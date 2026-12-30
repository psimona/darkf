// The journal record format: the closed `RecordType` registry, the one
// envelope every line carries, and the one body type per record
// (docs/specs/_built/journal/design.md, "Domain Types").
//
// Core owns the format; the engine owns every write (D-14). Only a release of
// darkf adds a type here (REQ-1): the enum values are the strings on disk, so
// a person can read a journal line without the code (D-3).

import type { WorkflowShape } from "./shape.ts";
import type { AgentRunnerKind } from "./types.ts";
import type { AgentUsageBody } from "./usage.ts";

// --- The envelope: the metadata that every line carries ---

/**
 * The clock and the place in the workflow (REQ-2). The tick carries the
 * clock; no visit counter exists, because the path is unique and the step
 * counter counts leaf visits (D-5). The records of the run itself carry the
 * empty path, step 0 and attempt 0.
 */
export interface WorkflowTick {
  /** Epoch milliseconds. */
  at: number;
  /** The enclosing composites and the node; unique. */
  path: string[];
  /** Leaf visits in the run; 0 at the start. */
  step: number;
  /** Retries and nudges inside the visit. */
  attempt: number;
}

/**
 * One envelope for every line. The discriminant is `type` (REQ-1). The journal
 * of a run belongs to one run, so no line holds the run id again — the
 * `workflow-start` body holds it (REQ-2).
 */
export interface JournalRecord<T extends RecordType = RecordType, B = undefined> {
  type: T;
  tick: WorkflowTick;
  body?: B;
}

// --- The body types: one body type per record ---

/** `workflow-start` (line 1): the identity of the run and the flow (REQ-2, REQ-4). */
export interface WorkflowStartBody {
  /**
   * One integer that names the record registry and the run layout (D-12).
   * A breaking change to a body, a type name or a file location raises it;
   * a new optional field or type does not. The current value is
   * `JOURNAL_FORMAT_VERSION`.
   */
  formatVersion: number;
  runId: string;
  pid: number;
  message?: string;
  /** The git remote of the repository the run works in, without credentials. */
  repositoryRemote?: string;
  /** The git `HEAD` of the workflow source; `dirty` when the source differs
   *  from it or no commit exists. */
  source: { commit?: string; dirty: boolean };
  /** The flow of the workflow (REQ-4). */
  shape: WorkflowShape;
  /** The session that launched the run, when the launching shell carried a
   *  harness signal (supervisor-session). */
  supervisorSessionId?: string;
  /** The harness that owns `supervisorSessionId` (for example `claude-code`
   *  or `opencode`). */
  supervisorHarness?: string;
}

/** `node-started`: a dispatch opens. */
export interface NodeStartedBody {
  /** The runner name an agent state selected. Absent for the default runner
   *  and for script dispatches. */
  runner?: string;
  /** The resolved agent runner's `kind`. Absent when it declares none. */
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
  /** The effective model of an agent dispatch (agent-telemetry REQ-1): the
   *  state's `agent.model` pin, else the workflow default `agent` model.
   *  Absent for script dispatches (agent-telemetry REQ-2); a nudge opens no
   *  visit, so it adds no second record. */
  model?: string;
}

/** `node-nudge`: the engine re-enters the attempt. */
export interface NodeNudgeBody {
  reason: CrashKind;
  /** The reason's text, for the kinds that carry text (for example the
   *  validation message). Lets the journal say what failed, not only that
   *  a nudge happened. */
  text?: string;
}

/**
 * A visit reached a verdict; shared by `node-succeeded` and `node-failed`.
 * The terminal record holds the routing event, no output (D-2).
 */
export interface OutcomeBody {
  event?: string;
  agentSessionId?: string;
}

/** `node-crashed`: a visit closed with a crash. */
export interface NodeCrashedBody {
  reason: CrashKind;
  /** At most 512 bytes, for the kinds that carry text. */
  text?: string;
}

/** `heartbeat`: the progress of the agent (REQ-3). */
export interface HeartbeatBody {
  agentStepCount?: number;
  agentIdleMs?: number;
}

/** `handoff`: the file a visit wrote to `record/handoff/` (REQ-15). */
export interface HandoffBody {
  file: FileRef;
}

/** `agent-usage`: one agent attempt (REQ-16). The body type lives in usage.ts — NodeResult.usage shares it. */

/** `artifacts`: the files a visit checked in (REQ-7). */
export interface ArtifactsBody {
  files: FileRef[];
}

/** `log`: one line of the log of a node (REQ-14, D-9). */
export interface LogBody {
  level: "debug" | "info" | "warn" | "error";
  /** At most 512 bytes, cut at a UTF-8 boundary (NFR-2). */
  message: string;
}

/** `wait-marker`: the payload of usage-limit-backoff (REQ-3, D-25). */
export interface WaitMarkerBody {
  probe: number;
  nextAttemptAt: number;
  waitedMs: number;
  /** The harness's own usage-limit message, when the runner reported one. */
  detail?: string;
}

/** `run-end`: the outcome of the run (REQ-3, D-24). */
export interface RunEndBody {
  outcome: "succeeded" | "failed" | "crashed";
}

/** `record-rejected`: a record the writer could not take (REQ-17, NFR-1). */
export interface RecordRejectedBody {
  reason: RejectReason;
  /** The file the rejected record named, when it named one. */
  path?: string;
}

// --- Shared types that bodies compose ---

/**
 * A reference to a file under the run directory: path, hash, byte count and
 * media type. Every reference carries a hash (D-1, D-17).
 */
export interface FileRef {
  /** Relative to `.darkf/run/<runId>/`. */
  path: string;
  sha256: string;
  bytes: number;
  mediaType: string;
}

/**
 * The closed set of the reason kinds. Holds the `kind` field of the existing
 * `CrashReason` union as a closed enum; the record holds only the kind and,
 * for the kinds that carry text, the short text — no other `CrashReason`
 * payload. The engine maps a `CrashReason` to its kind.
 */
export enum CrashKind {
  RunnerError = "runner-error",
  UsageLimit = "usage-limit",
  Timeout = "timeout",
  HandoffMissing = "handoff-missing",
  HandoffUnparseable = "handoff-unparseable",
  MalformedResult = "malformed-result",
  ValidationFailed = "validation-failed",
  NoTransition = "no-transition",
  UnresolvedTarget = "unresolved-target",
  DuplicateId = "duplicate-id",
  MaxSteps = "max-steps",
  CycleLimit = "cycle-limit",
  InvalidWorkflow = "invalid-workflow",
}

/** Why the writer refused a record or a file (REQ-17, NFR-1, NFR-4). */
export type RejectReason = "write-timeout" | "file-missing" | "file-too-large" | "invalid-record";

// --- The registry: the closed set of types (REQ-1) ---

/**
 * The closed set of record types; the values are the strings on disk (D-3).
 * Only a release of darkf adds a member (REQ-1).
 */
export enum RecordType {
  WorkflowStart = "workflow-start",
  NodeNudge = "node-nudge",
  NodeStarted = "node-started",
  NodeSucceeded = "node-succeeded",
  NodeFailed = "node-failed",
  NodeCrashed = "node-crashed",
  Handoff = "handoff",
  AgentUsage = "agent-usage",
  Artifacts = "artifacts",
  Log = "log",
  Heartbeat = "heartbeat",
  RecordRejected = "record-rejected",
  WaitMarker = "wait-marker",
  RunEnd = "run-end",
}

/**
 * The one body type per record (REQ-1). Adding a registry member without a
 * body here fails to compile: `KnownJournalRecord` indexes this table with
 * every member.
 */
export interface BodyFor {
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
  [RecordType.WaitMarker]: WaitMarkerBody;
  [RecordType.RunEnd]: RunEndBody;
}

/** A journal record of a known type, with its own body type. */
export type KnownJournalRecord = {
  [T in RecordType]: JournalRecord<T, BodyFor[T]>;
}[RecordType];

/**
 * The current value of `WorkflowStartBody.formatVersion` (D-12): one integer
 * that names the record registry and the run layout. A breaking change to a
 * body, a type name or a file location raises it; a new optional field or
 * type does not. Version 2 names the `scratch/` run layout; version 1 named
 * the `workspace/` one (path-model REQ-12, D-7), and the reader rejects it
 * (core/journal's `UnsupportedJournalVersionError`).
 */
export const JOURNAL_FORMAT_VERSION = 2;
