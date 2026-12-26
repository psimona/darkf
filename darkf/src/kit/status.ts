import {
  type CrashKind,
  foldRun,
  type NodeResult,
  type OpenVisit,
  parseJournal,
  type RunUsage,
  type RunVisit,
  type Task,
  type TaskList,
  type WorkflowShape,
} from "../core/index.ts";
import { journalTerminal, type RegistryStatus } from "./registry.ts";

export interface JournalDigest {
  /**
   * The dispatch that is open right now — where the run is (REQ-8). `null`
   * when no dispatch is open: a finished or dead run is nowhere, and how it
   * ended lives in `outcome`, `crash` and `finalResult`.
   */
  current: {
    /** The open dispatch's leaf node id. */
    state: string;
    phase: string;
    /** The `node-started` tick of the open attempt. */
    startedAt?: number;
    /**
     * The tick of the newest record on the open visit: heartbeats, nudges,
     * wait markers — and records of types this reader does not know (REQ-10)
     * — all refresh it, so a visit that went silent is measurable.
     */
    lastHeartbeat?: number;
    /** The agent-dispatch session of the open attempt (`node-started`
     *  body) — e.g. a resumable claude-code `--resume` session. Absent for
     *  script dispatches or runners that don't report one. */
    agentSessionId?: string;
    /** How many `node-nudge` records refreshed this visit (1..3) — see
     *  `nudgeWarning` and docs/specs/_built/session-nudge/spec.md. */
    nudgeAttempt?: number;
    /** The newest nudge's reason kind (`node-nudge` body). */
    nudgeReason?: CrashKind;
    /** Latest agent-reported step count, when the runner reports progress —
     *  see `agentStallWarning` and docs/specs/_built/agent-liveness/spec.md. */
    agentStepCount?: number;
    /** Milliseconds idle as of the last heartbeat — see `agentStallWarning`. */
    agentIdleMs?: number;
    /** Present while the engine is waiting out a provider usage-limit
     *  backoff for the current attempt (`wait-marker` body) — see
     *  `limitWarning` and docs/specs/_built/usage-limit-backoff/spec.md. */
    limitBackoff?: {
      probe: number;
      nextAttemptAt: number;
      waitedMs: number;
      detail?: string;
    };
  } | null;
  /**
   * The crash that ended the run: the last closed visit's `node-crashed`
   * kind and attempt. The engine ends the run right there, so the last
   * closed visit is the run's end whether or not the `run-end` record made
   * it to disk. A run-level guard crash (`RunEndBody` carries the outcome
   * only, D-24) leaves no kind to show — `crash` stays unset rather than
   * fabricating one.
   */
  crash?: { attempt: number; reason: CrashKind };
  /** Dispatches per leaf node id: one per `node-started` (REQ-3). */
  visits: Record<string, number>;
  runtimeMs: number | null;
  /**
   * The `workflow-start` tick — the anchor for a live run's total elapsed
   * ("how long has the run been going", not the current node's dwell).
   * Absent without a readable `workflow-start`; a live elapsed then falls
   * back to `runtimeMs`'s journal span.
   */
  runStartedAt?: number;
  /** The journal carries a readable `workflow-start` record (REQ-2). */
  hasBegin: boolean;
  /** The journal carries a readable `run-end` outcome (REQ-3). */
  hasEnd: boolean;
  /**
   * How that `run-end` record graded the run (REQ-3, D-24): `succeeded`,
   * `failed` or `crashed`. Absent when the journal carries no readable
   * `run-end` — `hasEnd` is its boolean shadow. A failed exit carries no
   * crash record and no workflow error, so this outcome is the one fact
   * that proves it.
   */
  outcome?: "succeeded" | "failed" | "crashed";
  /**
   * The routing event of the visit the run ended on, as the `NodeResult`
   * the journal still holds — the event is the only result fact a journal
   * line carries; the output sits in the handoff file it names (D-2).
   */
  finalResult?: NodeResult;
}

// Fold a journal's typed records into the one-shot digest `status` prints and
// `monitor` builds on (REQ-8). The fold reads the run state out of
// `parseJournal` + `foldRun` (core): a `node-started` opens the digest's
// `current`, the terminal records and `run-end` close it, and a visit is one
// dispatch — a heartbeat, nudge or wait marker refreshes it and opens no new
// one (REQ-3).
export function foldJournal(journalText: string): JournalDigest {
  const parsed = parseJournal(journalText);
  const run = foldRun(parsed);
  const digest: JournalDigest = {
    current: null,
    visits: run.visitCounts,
    runtimeMs: null,
    hasBegin: run.startedAt !== undefined,
    hasEnd: run.outcome !== null,
  };
  if (run.outcome !== null) digest.outcome = run.outcome;
  if (run.current !== null) digest.current = currentDigest(run.current);
  if (run.startedAt !== undefined) digest.runStartedAt = run.startedAt;
  const last = run.visits.at(-1);
  if (last?.phase === "crashed" && last.crashReason !== undefined) {
    digest.crash = { attempt: last.attempt, reason: last.crashReason };
  }
  if (run.outcome !== null && last?.event !== undefined) {
    digest.finalResult = { event: last.event };
  }
  const firstAt = parsed.records[0]?.tick.at;
  const lastAt = parsed.records.at(-1)?.tick.at;
  if (firstAt !== undefined && lastAt !== undefined) digest.runtimeMs = lastAt - firstAt;
  return digest;
}

/** The digest's view of the open dispatch: the leaf id and the visit's
 *  newest evidence, each field present only when a record carried it. */
function currentDigest(open: OpenVisit): JournalDigest["current"] {
  return {
    state: open.path.at(-1) ?? "",
    phase: "running",
    startedAt: open.startedAt,
    lastHeartbeat: open.lastAt,
    ...(open.agentSessionId !== undefined ? { agentSessionId: open.agentSessionId } : {}),
    ...(open.nudges > 0 ? { nudgeAttempt: open.nudges } : {}),
    ...(open.lastNudge !== undefined ? { nudgeReason: open.lastNudge.reason } : {}),
    ...(open.agentStepCount !== undefined ? { agentStepCount: open.agentStepCount } : {}),
    ...(open.agentIdleMs !== undefined ? { agentIdleMs: open.agentIdleMs } : {}),
    ...(open.wait !== undefined ? { limitBackoff: open.wait } : {}),
  };
}

// --- task lists (docs/specs/_built/task-list-json/spec.md) ---

export interface TaskListDigest {
  /** Strict count: only `done` tasks — pending, in-progress, and failed all
   *  count as not-done, so the plugin's `nn/mm` tab title is honest. */
  done: number;
  total: number;
  /** The task the file says the run is on — its `in-progress` status is
   *  authoritative (no journal join); `null` when nothing is in-progress. */
  current: Task | null;
  /** Non-null only when the list is incoherent about "where the run is":
   *  more than one task in-progress. A `TaskList` carries no timestamps, so
   *  a time-based stall isn't derivable here — staleness of the current row
   *  stays covered by the workflow view's own stall warning. */
  stall: string | null;
}

// Pure fold over a parsed TaskList for rendering: done/total counts, the
// current in-progress item, and stall state. Never throws — input is an
// already-narrowed TaskList (see `parseTaskList`).
export function foldTaskList(list: TaskList): TaskListDigest {
  const inProgress = list.tasks.filter((t) => t.status === "in-progress");
  return {
    done: list.tasks.filter((t) => t.status === "done").length,
    total: list.tasks.length,
    current: inProgress[0] ?? null,
    stall:
      inProgress.length > 1
        ? `${inProgress.length} tasks in-progress — expected one; the list's current position is ambiguous`
        : null,
  };
}

export type TerminalState =
  | "succeeded"
  | "failed"
  | "crashed"
  | "orphaned"
  | "host-died"
  | "failed-start"
  | "running";

// The terminal-state classifier. The journal's `run-end` outcome is
// authoritative for succeeded/failed/crashed (D-24; a crash the engine
// recorded without a following `run-end` grades too, see `journalTerminal`);
// only when the journal shows no terminal outcome does the PID decide
// (alive -> running, dead -> orphaned/host-died). The registry's own
// status/finishedAt are a best-effort cache that is never the authority, so
// they are deliberately not an input here — a stale "running" can never
// mask a journal-proven success into a false orphan. (Reading the registry
// to get the entry's pid and journal path is the resolution layer's job, in
// registry.ts.)
//
// `cachedStatus === "failed-start"` is the one deliberate exception to that
// rule: a failed-start run never gets a journal at all (the worker died
// before `run()` was ever called), so there is no journal-proven outcome
// this could ever mask — the registry is the only record that will ever
// exist. See docs/specs/_built/registry-lifecycle/spec.md.
export function classifyTerminal(
  journalText: string,
  pidAlive: boolean,
  opts?: { cachedStatus?: RegistryStatus; hostDied?: boolean },
): TerminalState {
  if (opts?.cachedStatus === "failed-start") return "failed-start";
  const outcome = journalTerminal(journalText);
  if (outcome) return outcome;
  if (pidAlive) return "running";
  if (opts?.hostDied) return "host-died";
  return "orphaned";
}

// --- run report ---

export interface ReportDispatch {
  /** The dispatch's leaf node id. */
  state: string;
  durationMs: number;
  phase: "succeeded" | "failed" | "crashed";
  /** The routing event (`node-succeeded`/`node-failed`). */
  event?: string;
  /** The reason kind (`node-crashed`). */
  reason?: CrashKind;
  /** The runner name the state selected; absent for the default runner. */
  runner?: string;
  /** The resolved agent runner's `kind`; absent when it declares none. */
  runnerKind?: string;
}

export interface ReportDigest {
  /** The run id, from the `workflow-start` body (REQ-2). Absent when the
   *  journal carries no readable one. */
  runId?: string;
  /** The run's own message, from the `workflow-start` body (REQ-2). */
  message?: string;
  /** The supervisor session recorded in `workflow-start` (supervisor-session). */
  supervisorSessionId?: string;
  /** The harness that owns `supervisorSessionId`. */
  supervisorHarness?: string;
  /** The flow of the workflow, from the `workflow-start` body (REQ-4) —
   *  enough to render the diagram with no `workflow.ts` in reach (REQ-8). */
  shape?: WorkflowShape;
  spanMs: number;
  dispatches: ReportDispatch[];
  visits: Record<string, number>;
  crashReasons: string[];
  /** The summed usage of the run's agent attempts — one `agent-usage`
   *  record per attempt, summed here (REQ-16). */
  usage: RunUsage;
}

/** Per-dispatch fold for `darkf report`: one row per `node-started`→terminal
 *  pair (REQ-3), plus the run identity and shape of `workflow-start`, the
 *  visit histogram, the crash-reason summary and the run's summed usage.
 *  This is the efficacy/efficiency view the one-shot status digest
 *  deliberately is not. */
export function foldReport(journalText: string): ReportDigest {
  const parsed = parseJournal(journalText);
  const run = foldRun(parsed);
  const digest: ReportDigest = {
    spanMs: 0,
    dispatches: [],
    visits: run.visitCounts,
    crashReasons: [],
    usage: run.usage,
  };
  if (run.runId !== undefined) digest.runId = run.runId;
  if (run.message !== undefined) digest.message = run.message;
  if (run.supervisorSessionId !== undefined) digest.supervisorSessionId = run.supervisorSessionId;
  if (run.supervisorHarness !== undefined) digest.supervisorHarness = run.supervisorHarness;
  if (run.shape !== undefined) digest.shape = run.shape;
  for (const visit of run.visits) {
    digest.dispatches.push(dispatchOf(visit));
    if (visit.phase === "crashed" && visit.crashReason !== undefined) {
      digest.crashReasons.push(visit.crashReason);
    }
  }
  const firstAt = parsed.records[0]?.tick.at;
  const lastAt = parsed.records.at(-1)?.tick.at;
  if (firstAt !== undefined && lastAt !== undefined) digest.spanMs = lastAt - firstAt;
  return digest;
}

/** The report row of one completed dispatch. */
function dispatchOf(visit: RunVisit): ReportDispatch {
  return {
    state: visit.path.at(-1) ?? "",
    durationMs: visit.durationMs,
    phase: visit.phase,
    ...(visit.event !== undefined ? { event: visit.event } : {}),
    ...(visit.phase === "crashed" && visit.crashReason !== undefined
      ? { reason: visit.crashReason }
      : {}),
    ...(visit.runner !== undefined ? { runner: visit.runner } : {}),
    ...(visit.runnerKind !== undefined ? { runnerKind: visit.runnerKind } : {}),
  };
}

// --- stall detection (warn-only; the supervisor owns the reaction) ---

export const STALL_AFTER_MS = 3 * 30_000;

/** Warn-only stall check for an open dispatch: heartbeats older than
 *  STALL_AFTER_MS mean the runner stopped proving liveness. Never acts —
 *  informing the supervisor is the whole contract. */
export function stallWarning(digest: JournalDigest, now: number = Date.now()): string | null {
  const hb = digest.current?.lastHeartbeat;
  if (digest.current?.phase !== "running" || hb === undefined) return null;
  const silentFor = now - hb;
  if (silentFor <= STALL_AFTER_MS) return null;
  return `stall suspected: no heartbeat for ${Math.round(silentFor / 1000)}s (state: ${digest.current.state}) — supervisor decides`;
}

// Placeholder default, not yet measured against real runs — see
// docs/specs/_built/agent-liveness/spec.md's open questions (a long tool-execution
// gap, e.g. a 10-minute build, looks identical to a hung provider; the
// warning's step count is what lets the supervisor tell them apart).
export const AGENT_STALL_MS = 15 * 60_000;

/** Warn-only agent-level stall check: distinct from `stallWarning` (engine
 *  heartbeat liveness, proves only that the engine loop is alive) — this
 *  watches whether the AGENT is making step progress. A hung LLM backend
 *  still produces healthy engine heartbeats; this is what catches that.
 *  Absent `agentIdleMs` (script dispatch, or a runner that doesn't report
 *  progress) never warns — there's no evidence either way. Never acts. */
export function agentStallWarning(digest: JournalDigest, now: number = Date.now()): string | null {
  const hb = digest.current?.lastHeartbeat;
  const idleAsOfHeartbeat = digest.current?.agentIdleMs;
  if (digest.current?.phase !== "running" || hb === undefined || idleAsOfHeartbeat === undefined) {
    return null;
  }
  const liveIdleMs = idleAsOfHeartbeat + Math.max(0, now - hb);
  if (liveIdleMs <= AGENT_STALL_MS) return null;
  const steps = digest.current.agentStepCount ?? 0;
  return `agent stall suspected: no step event for ${Math.round(liveIdleMs / 60_000)}m (state: ${digest.current.state}, steps so far: ${steps}) — supervisor decides`;
}

/** Warn-only nudge-in-progress note, same contract as `stallWarning`: a
 *  nudge is already visible the instant the engine issues it
 *  (`nudgeAttempt`/`nudgeReason` are set then, not gated behind a
 *  heartbeat) — this is purely a display string, never acts.
 *  "3" mirrors darkf-engine's own fixed nudge budget (run.ts); kept as a
 *  literal here rather than imported, same as this module already treats
 *  other engine constants (e.g. `STALL_AFTER_MS`) as display-only
 *  knowledge, not a shared dependency. */
export function nudgeWarning(digest: JournalDigest): string | null {
  const { nudgeAttempt, nudgeReason } = digest.current ?? {};
  if (digest.current?.phase !== "running" || nudgeAttempt === undefined) return null;
  return `nudging attempt ${nudgeAttempt}/3 (${nudgeReason}) — supervisor decides`;
}

// Display-only usage-limit config defaults (docs/specs/_built/usage-limit-backoff/
// spec.md), mirroring how this module already treats other engine constants
// as display knowledge, not a shared dependency. The denominator assumes the
// defaults; a leaf overriding usageLimitRetryMs/usageLimitMaxWaitMs renders
// a best-effort total until leaf config is recorded in the journal.
const USAGE_LIMIT_RETRY_MS = 30 * 60_000;
const USAGE_LIMIT_MAX_WAIT_MS = 24 * 60 * 60_000;

/** Warn-only usage-limit wait note, same contract as `stallWarning`: folded
 *  from the latest running status's `limitBackoff` — present only while the
 *  engine sleeps between usage-limit re-probes, so the supervisor sees the
 *  wait instead of silence. Purely a display string, never acts. */
export function limitWarning(digest: JournalDigest, now: number = Date.now()): string | null {
  const backoff = digest.current?.limitBackoff;
  if (digest.current?.phase !== "running" || backoff === undefined) return null;
  const totalProbes = Math.ceil(USAGE_LIMIT_MAX_WAIT_MS / USAGE_LIMIT_RETRY_MS);
  const minutes = Math.max(0, Math.round((backoff.nextAttemptAt - now) / 60_000));
  return `usage limit — probe ${backoff.probe}/${totalProbes}, next attempt in ${minutes}m`;
}
