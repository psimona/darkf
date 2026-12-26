// The run fold: folds a parsed journal into the state of the run — what the
// run is, where it is and how it ended (REQ-8,
// docs/specs/_built/journal/design.md, "Components and Composition"). Core owns the
// fold; the kit folds and the CLI readers build on it, and outside tools
// call it on a `ParsedJournal` from parseJournal. It reads no file and
// imports no module outside core, so a process with only the run folder can
// fold the run state (REQ-8).
//
// A visit holds one `node-started` and one terminal record; a `heartbeat`,
// `node-nudge` or `wait-marker` refreshes the open visit and never opens a
// new one, so the fold shows one visit per dispatch (REQ-3). The fold sums
// the `agent-usage` records of a run — there is no usage file (REQ-16).
//
// The journal is input a reader must check (design.md, "Security facts"):
// parseJournal guarantees a valid envelope per kept record, but a body's
// shape is the formatVersion's contract (D-12), never re-checked per line.
// foldRun therefore narrows every body field it reads and never throws on
// one record — a malformed body leaves its field out, the fold goes on.

import type { ParsedJournal, ParsedRecord } from "./journal.ts";
import {
  CrashKind,
  type HeartbeatBody,
  type NodeCrashedBody,
  type NodeNudgeBody,
  type NodeStartedBody,
  type OutcomeBody,
  RecordType,
  type RunEndBody,
  type WaitMarkerBody,
  type WorkflowStartBody,
} from "./records.ts";
import type { WorkflowShape } from "./shape.ts";
import type { AgentRunnerKind } from "./types.ts";
import type { AgentUsageBody } from "./usage.ts";

// --- What the fold produces ---

/** One completed dispatch: one `node-started`, one terminal record (REQ-3). */
export interface RunVisit {
  /** The node path of the dispatch — the leaf last (D-5). */
  path: string[];
  /** The leaf visit counter; constant across the visit's attempts (D-5, D-8). */
  step: number;
  /** The attempt the terminal record carries. */
  attempt: number;
  /** The `node-started` tick time. */
  startedAt: number;
  /** The terminal tick time. */
  endedAt: number;
  /** `endedAt - startedAt`, never negative. */
  durationMs: number;
  /** How the visit closed. */
  phase: "succeeded" | "failed" | "crashed";
  /** The routing event (`node-succeeded`/`node-failed`). */
  event?: string;
  /** The reason kind (`node-crashed`); absent when the body carries none the fold knows. */
  crashReason?: CrashKind;
  /** The runner fields and the session of the dispatch (`node-started`, refined by the terminal). */
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
}

/** The dispatch that is open right now: where the run is (REQ-8). */
export interface OpenVisit {
  /** The node path of the dispatch — the leaf last (D-5). */
  path: string[];
  /** The leaf visit counter; constant across the visit's attempts (D-5, D-8). */
  step: number;
  /** The highest attempt the visit's records carry so far. */
  attempt: number;
  /** The `node-started` tick time. */
  startedAt: number;
  /**
   * The tick time of the newest record on this path. Heartbeats, nudges,
   * wait markers — and records of types this reader does not know (REQ-10) —
   * refresh it: something happened here, when and where.
   */
  lastAt: number;
  /** The newest heartbeat's tick time. */
  lastHeartbeatAt?: number;
  /** The newest heartbeat's progress fields (REQ-3). */
  agentStepCount?: number;
  agentIdleMs?: number;
  /** The newest usage-limit wait payload on this visit (D-25). */
  wait?: WaitMarkerBody;
  /** How many `node-nudge` records refreshed this visit. */
  nudges: number;
  /** The newest nudge whose body carries a known reason kind. */
  lastNudge?: { attempt: number; reason: CrashKind };
  /** The runner fields and session the `node-started` body carried. */
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
}

/** The sum of the `agent-usage` records of a run (REQ-16). */
export interface RunUsage {
  /** How many agent attempts the run recorded: one record per attempt (REQ-16). */
  attempts: number;
  inputTokens: number;
  outputTokens: number;
  /** Summed only when at least one attempt reported them. */
  reasoningTokens?: number;
  /** Summed only when at least one attempt reported them. */
  cachedInputTokens?: number;
  /** Summed only when at least one attempt reported a cost. */
  costUsd?: number;
}

/**
 * The state of one run, folded from its journal alone (REQ-8): what the run
 * is (the identity and shape of `workflow-start`), where it is (`current`),
 * and how it ended (`outcome`). Every identity field is absent when the
 * journal carries no readable `workflow-start` body; `outcome` is `null`
 * while the journal carries no readable `run-end`.
 */
export interface RunDigest {
  /** The journal's `formatVersion` (D-12), `0` when it carries no readable one. */
  formatVersion: number;
  runId?: string;
  pid?: number;
  message?: string;
  repositoryRemote?: string;
  /** The git `HEAD` of the workflow source (REQ-2). */
  source?: { commit?: string; dirty: boolean };
  /** The supervisor session recorded in `workflow-start` (supervisor-session). */
  supervisorSessionId?: string;
  /** The harness that owns `supervisorSessionId`. */
  supervisorHarness?: string;
  /** The flow of the workflow, from the `workflow-start` body (REQ-4): enough to render the diagram without `workflow.ts` (REQ-8). */
  shape?: WorkflowShape;
  /** The `workflow-start` tick time. */
  startedAt?: number;
  /** The `run-end` tick time. */
  endedAt?: number;
  /** How the run ended: the `run-end` outcome (REQ-3); `null` when none is readable. */
  outcome: "succeeded" | "failed" | "crashed" | null;
  /** The open dispatch; `null` when none is open (REQ-8). */
  current: OpenVisit | null;
  /** One entry per completed dispatch, in journal order (REQ-3). */
  visits: RunVisit[];
  /**
   * Visits per leaf node id: one per dispatch, counted at its `node-started`
   * (REQ-3). An open visit counts too; heartbeats, nudges and wait markers
   * never add one.
   */
  visitCounts: Record<string, number>;
  /** The summed usage of the run's agent attempts (REQ-16). */
  usage: RunUsage;
}

// --- The fold ---

const CRASH_KINDS: ReadonlySet<string> = new Set(Object.values(CrashKind));

function isCrashKind(value: unknown): value is CrashKind {
  return typeof value === "string" && CRASH_KINDS.has(value);
}

function isOutcome(value: unknown): value is RunEndBody["outcome"] {
  return value === "succeeded" || value === "failed" || value === "crashed";
}

/** A body field the fold can trust: a string. */
function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** A body field the fold can trust: a finite number. */
function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * A record's body as the unknown value it is. parseJournal narrowed the
 * envelope, not the body: a known type's body is whatever the writer put
 * there (D-12), and a raw envelope's body stays unparsed (REQ-10).
 */
function bodyOf(record: ParsedRecord): unknown {
  return "body" in record ? record.body : undefined;
}

/**
 * Fold a parsed journal into the state of its run (REQ-8). Pure and
 * synchronous, and never throws on one record: a record the fold cannot
 * read leaves its contribution out and the fold goes on. A `node-started`
 * opens a visit; a terminal record for the same node path closes it; a
 * `heartbeat`, `node-nudge`, `wait-marker` — or a record of a type this
 * reader does not know — refreshes the open visit and never opens one
 * (REQ-3). Every `agent-usage` record adds one attempt to the usage sum
 * (REQ-16).
 */
export function foldRun(journal: ParsedJournal): RunDigest {
  const digest: RunDigest = {
    formatVersion: journal.formatVersion,
    outcome: null,
    current: null,
    visits: [],
    visitCounts: {},
    usage: { attempts: 0, inputTokens: 0, outputTokens: 0 },
  };

  // The dispatches that opened and never closed, keyed by their node path.
  // Dispatch is sequential, so this holds at most one honest entry; a second
  // `node-started` on the same path supersedes the stale open — it never got
  // a terminal record, so it never completes a visit.
  const open = new Map<string, OpenVisit>();

  for (const record of journal.records) {
    const { type, tick } = record;
    const key = tick.path.join(">");

    // What the run is: the identity and shape of `workflow-start` (REQ-2,
    // REQ-4, REQ-8). The last one wins, as with `run-end` below.
    if (type === RecordType.WorkflowStart) {
      const body = bodyOf(record) as Partial<WorkflowStartBody> | null;
      if (body && typeof body === "object") {
        const runId = str(body.runId);
        const pid = num(body.pid);
        const message = str(body.message);
        const repositoryRemote = str(body.repositoryRemote);
        const supervisorSessionId = str(body.supervisorSessionId);
        const supervisorHarness = str(body.supervisorHarness);
        if (runId !== undefined) digest.runId = runId;
        if (pid !== undefined) digest.pid = pid;
        if (message !== undefined) digest.message = message;
        if (repositoryRemote !== undefined) digest.repositoryRemote = repositoryRemote;
        if (supervisorSessionId !== undefined) digest.supervisorSessionId = supervisorSessionId;
        if (supervisorHarness !== undefined) digest.supervisorHarness = supervisorHarness;
        const source = body.source as { commit?: unknown; dirty?: unknown } | undefined;
        const commit = source && typeof source === "object" ? str(source.commit) : undefined;
        if (source && typeof source === "object" && typeof source.dirty === "boolean") {
          digest.source = {
            dirty: source.dirty,
            ...(commit !== undefined ? { commit } : {}),
          };
        }
        // The shape renders the diagram of the run (REQ-8). Its inner
        // details are the formatVersion's contract; take the object as-is.
        if (body.shape && typeof body.shape === "object") {
          digest.shape = body.shape as WorkflowShape;
        }
      }
      digest.startedAt = tick.at;
      continue;
    }

    // How the run ended: the `run-end` outcome (REQ-3, REQ-8).
    if (type === RecordType.RunEnd) {
      const outcome = (bodyOf(record) as Partial<RunEndBody> | null)?.outcome;
      if (isOutcome(outcome)) {
        digest.outcome = outcome;
        digest.endedAt = tick.at;
      }
      continue;
    }

    // Where the run is: any record on an open visit's path refreshes it.
    const openVisit = open.get(key);
    if (openVisit) {
      openVisit.lastAt = Math.max(openVisit.lastAt, tick.at);
      if (tick.attempt > openVisit.attempt) openVisit.attempt = tick.attempt;
    }

    if (type === RecordType.NodeStarted) {
      // One visit per dispatch (REQ-3): the start opens; the leaf id counts it.
      const body = bodyOf(record) as Partial<NodeStartedBody> | null;
      const runner = str(body?.runner);
      const runnerKind = str(body?.runnerKind);
      const agentSessionId = str(body?.agentSessionId);
      open.set(key, {
        path: [...tick.path],
        step: tick.step,
        attempt: tick.attempt,
        startedAt: tick.at,
        lastAt: tick.at,
        nudges: 0,
        ...(runner !== undefined ? { runner } : {}),
        ...(runnerKind !== undefined ? { runnerKind: runnerKind as AgentRunnerKind } : {}),
        ...(agentSessionId !== undefined ? { agentSessionId } : {}),
      });
      const leaf = tick.path.at(-1) ?? "";
      digest.visitCounts[leaf] = (digest.visitCounts[leaf] ?? 0) + 1;
      continue;
    }

    // One terminal record closes the visit it belongs to (REQ-3).
    if (
      type === RecordType.NodeSucceeded ||
      type === RecordType.NodeFailed ||
      type === RecordType.NodeCrashed
    ) {
      if (openVisit === undefined) continue; // terminal without its start: nothing to close
      open.delete(key);
      const body = bodyOf(record) as (Partial<OutcomeBody> & Partial<NodeCrashedBody>) | null;
      const phase =
        type === RecordType.NodeSucceeded
          ? ("succeeded" as const)
          : type === RecordType.NodeFailed
            ? ("failed" as const)
            : ("crashed" as const);
      const event = str(body?.event);
      const crashReason = body?.reason;
      const session = str(body?.agentSessionId) ?? openVisit.agentSessionId;
      digest.visits.push({
        path: openVisit.path,
        step: openVisit.step,
        attempt: tick.attempt,
        startedAt: openVisit.startedAt,
        endedAt: tick.at,
        durationMs: Math.max(0, tick.at - openVisit.startedAt),
        phase,
        ...(phase !== "crashed" && event !== undefined ? { event } : {}),
        ...(phase === "crashed" && isCrashKind(crashReason) ? { crashReason } : {}),
        ...(openVisit.runner !== undefined ? { runner: openVisit.runner } : {}),
        ...(openVisit.runnerKind !== undefined ? { runnerKind: openVisit.runnerKind } : {}),
        ...(session !== undefined ? { agentSessionId: session } : {}),
      });
      continue;
    }

    // The refresh records: heartbeats carry the agent's progress (REQ-3),
    // nudges and wait markers mark the re-entries inside the visit.
    if (type === RecordType.Heartbeat) {
      if (openVisit === undefined) continue;
      const body = bodyOf(record) as Partial<HeartbeatBody> | null;
      const stepCount = num(body?.agentStepCount);
      const idleMs = num(body?.agentIdleMs);
      openVisit.lastHeartbeatAt = tick.at;
      if (stepCount !== undefined) openVisit.agentStepCount = stepCount;
      if (idleMs !== undefined) openVisit.agentIdleMs = idleMs;
      continue;
    }
    if (type === RecordType.NodeNudge) {
      if (openVisit === undefined) continue;
      const body = bodyOf(record) as Partial<NodeNudgeBody> | null;
      const reason = body?.reason;
      openVisit.nudges++;
      if (isCrashKind(reason)) {
        openVisit.lastNudge = { reason, attempt: tick.attempt };
      }
      continue;
    }
    if (type === RecordType.WaitMarker) {
      if (openVisit === undefined) continue;
      const body = bodyOf(record) as Partial<WaitMarkerBody> | null;
      const probe = num(body?.probe);
      const nextAttemptAt = num(body?.nextAttemptAt);
      const waitedMs = num(body?.waitedMs);
      if (probe !== undefined && nextAttemptAt !== undefined && waitedMs !== undefined) {
        const detail = str(body?.detail);
        const priorDetail = openVisit.wait?.detail;
        const keptDetail =
          detail !== undefined && detail.length > 0
            ? detail
            : priorDetail !== undefined && priorDetail.length > 0
              ? priorDetail
              : undefined;
        openVisit.wait = {
          probe,
          nextAttemptAt,
          waitedMs,
          ...(keptDetail !== undefined ? { detail: keptDetail } : {}),
        };
      }
      continue;
    }

    // The usage of one agent attempt (REQ-16): the fold sums the tokens of
    // the run. Optional fields sum only from the attempts that reported them.
    if (type === RecordType.AgentUsage) {
      const body = bodyOf(record) as Partial<AgentUsageBody> | null;
      digest.usage.attempts++;
      const input = num(body?.inputTokens);
      const output = num(body?.outputTokens);
      const reasoning = num(body?.reasoningTokens);
      const cached = num(body?.cachedInputTokens);
      const cost = num(body?.costUsd);
      if (input !== undefined) digest.usage.inputTokens += input;
      if (output !== undefined) digest.usage.outputTokens += output;
      if (reasoning !== undefined) {
        digest.usage.reasoningTokens = (digest.usage.reasoningTokens ?? 0) + reasoning;
      }
      if (cached !== undefined) {
        digest.usage.cachedInputTokens = (digest.usage.cachedInputTokens ?? 0) + cached;
      }
      if (cost !== undefined) digest.usage.costUsd = (digest.usage.costUsd ?? 0) + cost;
    }

    // `log`, `artifacts`, `handoff`, `record-rejected` and raw envelopes
    // (REQ-10) carry nothing the run state folds; their tick already
    // refreshed the open visit above.
  }

  // The open visit with the newest start is where the run is (REQ-8).
  for (const visit of open.values()) {
    if (
      digest.current === null ||
      visit.startedAt > digest.current.startedAt ||
      (visit.startedAt === digest.current.startedAt && visit.lastAt > digest.current.lastAt)
    ) {
      digest.current = visit;
    }
  }
  return digest;
}
