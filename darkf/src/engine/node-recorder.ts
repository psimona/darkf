// The Node recorder: builds the lifecycle records of the dispatch loop from
// its loop state and hands each one to the journal writer
// (docs/specs/_built/journal/design.md, component row "Node recorder", "Recording a
// visit (engine)"). It builds each typed record — the lifecycle types of the
// closed `RecordType` registry with their flat bodies (REQ-3) — and gives it
// to the `emit` function run() wires to the writer and the `onEvent`
// observer. The engine owns every journal write (D-14): a workflow never
// sees this recorder, so a workflow cannot write a journal line (REQ-1).
//
// One visit per dispatch: `node-started` opens the visit, one terminal
// record closes it — `node-succeeded` or `node-failed` with the routing
// event, or `node-crashed` with the reason kind and its short text — and a
// `heartbeat`, `node-nudge` or `wait-marker` record refreshes the open visit
// and never opens one (REQ-3). The run itself always ends with `run-end`,
// written on the run-level tick: the empty path, step 0, attempt 0
// (REQ-2, D-24).

import {
  type AgentRunnerKind,
  CrashKind,
  type CrashReason,
  type KnownJournalRecord,
  type NodeCrashedBody,
  type NodeResult,
  type NodeStartedBody,
  type OutcomeBody,
  RecordType,
  type RunEndBody,
  type WaitMarkerBody,
  type WorkflowTick,
} from "../core/index.ts";

/** The engine maps a `CrashReason` to its closed `CrashKind` (REQ-3). */
const CRASH_KIND: Record<CrashReason["kind"], CrashKind> = {
  "runner-error": CrashKind.RunnerError,
  "usage-limit": CrashKind.UsageLimit,
  timeout: CrashKind.Timeout,
  "handoff-missing": CrashKind.HandoffMissing,
  "handoff-unparseable": CrashKind.HandoffUnparseable,
  "malformed-result": CrashKind.MalformedResult,
  "validation-failed": CrashKind.ValidationFailed,
  "no-transition": CrashKind.NoTransition,
  "unresolved-target": CrashKind.UnresolvedTarget,
  "duplicate-id": CrashKind.DuplicateId,
  "max-steps": CrashKind.MaxSteps,
  "cycle-limit": CrashKind.CycleLimit,
  "invalid-workflow": CrashKind.InvalidWorkflow,
};

/** The one text payload a `CrashReason` carries, for the kinds that carry text. */
function crashText(reason: CrashReason): string | undefined {
  switch (reason.kind) {
    case "runner-error":
      return reason.error;
    case "usage-limit":
      return reason.detail;
    case "handoff-unparseable":
      return reason.parseError;
    case "validation-failed":
      return reason.message;
    default:
      return undefined;
  }
}

/** The terminal body: the routing event and the session, no output (D-2). */
function outcomeBody(result: NodeResult): OutcomeBody {
  return {
    ...(result.event !== undefined ? { event: result.event } : {}),
    ...(result.agentSessionId !== undefined ? { agentSessionId: result.agentSessionId } : {}),
  };
}

/** The fields a `node-started` body carries: the runner, the session and the
 *  model. */
export interface DispatchOpenFields {
  /** The runner name an agent state selected. Absent for the default runner. */
  runner?: string;
  /** The resolved agent runner's `kind`. Absent when it declares none. */
  runnerKind?: AgentRunnerKind;
  /** The session the dispatch resumes, when a previous attempt established one. */
  agentSessionId?: string;
  /** The effective model of an agent dispatch (agent-telemetry REQ-1): the
   *  state's `agent.model` pin, else the workflow default `agent` model.
   *  Absent for script dispatches (agent-telemetry REQ-2). */
  model?: string;
}

/** The agent progress a `heartbeat` body carries (REQ-3, D-25). */
export interface DispatchProgressFields {
  agentStepCount?: number;
  agentIdleMs?: number;
}

/**
 * The lifecycle records of the dispatch loop (REQ-3). Every method builds
 * its record and hands it to `emit` — never throws, never blocks: the
 * writer owns the append and its guard (NFR-1).
 */
export interface NodeRecorder {
  /** A dispatch opens the visit, with the runner fields, the session id and
   *  the model. */
  opened(tick: WorkflowTick, fields: DispatchOpenFields): void;
  /** The open visit's heartbeat, carrying the newest progress of the agent. */
  heartbeat(tick: WorkflowTick, progress: DispatchProgressFields): void;
  /** A nudge re-enters the attempt; it refreshes the open visit. */
  nudged(tick: WorkflowTick, reason: CrashReason): void;
  /** A usage-limit wait; it refreshes the open visit (D-25). */
  waited(tick: WorkflowTick, body: WaitMarkerBody): void;
  /** The visit closes with its verdict and the routing event. */
  closed(tick: WorkflowTick, verdict: "succeeded" | "failed", result: NodeResult): void;
  /** A crashing visit closes with the reason kind and its short text. */
  crashed(tick: WorkflowTick, reason: CrashReason): void;
  /** The run ends with its outcome, on the run-level tick (D-24). */
  runEnded(outcome: RunEndBody["outcome"], at: number): void;
}

/**
 * Build the dispatch loop's lifecycle records. `emit` receives each record
 * exactly once, in call order — run() wires it to the journal writer's
 * `append` and the `RunOptions.onEvent` observer, so the journal file and
 * the live stream carry the same records.
 */
export function createNodeRecorder(emit: (record: KnownJournalRecord) => void): NodeRecorder {
  return {
    opened(tick, fields) {
      const body: NodeStartedBody = {
        ...(fields.runner !== undefined ? { runner: fields.runner } : {}),
        ...(fields.runnerKind !== undefined ? { runnerKind: fields.runnerKind } : {}),
        ...(fields.agentSessionId !== undefined ? { agentSessionId: fields.agentSessionId } : {}),
        ...(fields.model !== undefined ? { model: fields.model } : {}),
      };
      emit({ type: RecordType.NodeStarted, tick, body });
    },

    heartbeat(tick, progress) {
      emit({
        type: RecordType.Heartbeat,
        tick,
        body: {
          ...(progress.agentStepCount !== undefined
            ? { agentStepCount: progress.agentStepCount }
            : {}),
          ...(progress.agentIdleMs !== undefined ? { agentIdleMs: progress.agentIdleMs } : {}),
        },
      });
    },

    nudged(tick, reason) {
      const text = crashText(reason);
      emit({
        type: RecordType.NodeNudge,
        tick,
        body: {
          reason: CRASH_KIND[reason.kind],
          ...(text !== undefined ? { text } : {}),
        },
      });
    },

    waited(tick, body) {
      emit({ type: RecordType.WaitMarker, tick, body });
    },

    closed(tick, verdict, result) {
      const body = outcomeBody(result);
      if (verdict === "succeeded") {
        emit({ type: RecordType.NodeSucceeded, tick, body });
      } else {
        emit({ type: RecordType.NodeFailed, tick, body });
      }
    },

    crashed(tick, reason) {
      const text = crashText(reason);
      const body: NodeCrashedBody = {
        reason: CRASH_KIND[reason.kind],
        ...(text !== undefined ? { text } : {}),
      };
      emit({ type: RecordType.NodeCrashed, tick, body });
    },

    runEnded(outcome, at) {
      emit({
        type: RecordType.RunEnd,
        tick: { at, path: [], step: 0, attempt: 0 },
        body: { outcome },
      });
    },
  };
}
