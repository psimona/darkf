import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AgentProgress,
  type AgentRunner,
  type AgentRunnerKind,
  type AgentStateDef,
  buildRegistry,
  type CrashReason,
  type DispatchInfo,
  DONE,
  DuplicateStateIdError,
  effectiveAgent,
  enter,
  FAILED,
  isAgentFailure,
  isComposite,
  isNodeResult,
  type NodeEvent,
  type NodeResult,
  type NodeStatus,
  type RegistryEntry,
  type RunResult,
  resolveTarget,
  type ScriptRunner,
  type StepTrace,
  validateWorkflow,
  type WorkflowDef,
} from "../core/index.ts";
import { createJsonlEventLogger } from "./eventLog.ts";

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000; // 1h — high default ceiling, not a tuning knob
const DEFAULT_MAX_STEPS = 1000;
// Usage-limit backoff defaults (docs/specs/_built/usage-limit-backoff/spec.md) —
// the leaf-config fields on BaseLeafDef fall back to these. Fixed 30-min
// probe interval, deliberately not the provider message's quoted reset time
// (its timezone is not the supervisor's); 24h bounds the total wait per
// node visit before the run crashes with the last usage-limit reason.
const DEFAULT_USAGE_LIMIT_RETRY_MS = 30 * 60 * 1000;
const DEFAULT_USAGE_LIMIT_MAX_WAIT_MS = 24 * 60 * 60 * 1000;
// Bounded in-session repair attempts per outer attempt (see
// docs/specs/_built/session-nudge/spec.md) — not a `def.retries`-style tuning
// knob, deliberately fixed.
const NUDGE_LIMIT = 3;
const NUDGEABLE_KINDS = new Set<CrashReason["kind"]>([
  "handoff-missing",
  "handoff-unparseable",
  "no-transition",
  "validation-failed",
]);
function isNudgeable(reason: CrashReason): boolean {
  return NUDGEABLE_KINDS.has(reason.kind);
}

class TimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new TimeoutError(`timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

const defaultScriptRunner: ScriptRunner = {
  async run(_id, def, handoff, baseDir, info) {
    const url = pathToFileURL(`${baseDir}/${def.file}`).href;
    const mod = await import(url);
    // Scripts get the DispatchInfo too — rootDir lets a script act on the
    // target repo (spawn builds, read files) without hardcoding its location.
    const fn = mod.default as (
      handoff: NodeResult,
      info: DispatchInfo,
    ) => NodeResult | Promise<NodeResult>;
    return await fn(handoff, info);
  },
};

export interface RunOptions {
  workflow: WorkflowDef;
  /** Seed handed to the first node's dispatch, in place of a predecessor's result. Same shape as every other handoff — no special-casing. Default `{}`. */
  input?: NodeResult;
  /** Default runner, for agent states that name none. */
  agentRunner?: AgentRunner;
  /** Runners an agent state selects by name through `AgentStateDef.runner`. */
  agentRunners?: Record<string, AgentRunner>;
  scriptRunner?: ScriptRunner;
  /** Live-runtime heartbeat cadence for open dispatches (default 30s, 0 disables). */
  heartbeatMs?: number;
  baseDir?: string;
  maxSteps?: number;
  /** Fires on every transition of every node's execution machine, live, as it happens. */
  onEvent?: (event: NodeEvent) => void;
  /** Root for run artifacts. Default: cwd. Every run always journals to `<rootDir>/.darkf/run/<runId>/journal.jsonl` — not optional. */
  rootDir?: string;
  /** Run identifier. A UUID when omitted. Honored by callers that must key external state (e.g. `darkf-cli`'s registry entry) to the run's own journal directory. */
  runId?: string;
}

export async function run(opts: RunOptions): Promise<RunResult> {
  const runId = opts.runId ?? crypto.randomUUID();
  const trace: StepTrace[] = [];
  let handoff: NodeResult = opts.input ?? {};
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const scriptRunner = opts.scriptRunner ?? defaultScriptRunner;
  const baseDir = opts.baseDir ?? process.cwd();
  const rootDir = opts.rootDir ?? process.cwd();

  const journalPath = join(rootDir, ".darkf", "run", runId, "journal.jsonl");
  const jsonlLogger = createJsonlEventLogger(journalPath);

  function emit(status: NodeStatus, state: string, scopePath: string[]): void {
    const event: NodeEvent = { runId, state, scopePath, status, timestamp: Date.now() };
    jsonlLogger(event);
    opts.onEvent?.(event);
  }

  function crashed(
    reason: CrashReason,
    attempt: number,
    state: string,
    scopePath: string[],
  ): RunResult {
    const status: NodeStatus = { phase: "crashed", reason, attempt };
    emit(status, state, scopePath);
    return { runId, trace, node: status };
  }

  // Run begin marker: the run machine's own first transition. Emitted before
  // buildRegistry (not merely before the dispatch loop) so it is
  // journal.jsonl's first line even if the registry build crashes and
  // returns before the loop. `handoff` here is the run's seed
  // (`opts.input ?? {}`), unchanged since it was set above.
  emit({ phase: "succeeded", result: handoff }, DONE, []);

  let registry: Map<string, RegistryEntry>;
  try {
    registry = buildRegistry(opts.workflow);
  } catch (err) {
    if (err instanceof DuplicateStateIdError) {
      return crashed({ kind: "duplicate-id", id: err.id }, 0, err.id, []);
    }
    throw err;
  }

  const validationErrors = validateWorkflow(registry, opts.workflow, {
    names: Object.keys(opts.agentRunners ?? {}),
    hasDefault: opts.agentRunner !== undefined,
  });
  if (validationErrors.length > 0) {
    return crashed(
      { kind: "invalid-workflow", errors: validationErrors },
      0,
      opts.workflow.initial,
      [],
    );
  }

  let current = enter(registry, opts.workflow.initial);
  let steps = 0;
  const cycleCounters = new Map<string, number>();
  // The immediately preceding dispatch's scopePath — lets the cycle-count
  // loop below tell "still inside the same pass through this composite"
  // apart from "just entered it again" (a composite id present here keeps
  // accumulating; one absent here is a fresh entry and resets to 0). Each
  // composite id's freshness is independent of its ancestors'/descendants'
  // — diving into a nested composite for the first time doesn't reset an
  // outer composite that's still mid-pass, and vice versa.
  let previousScopePath: string[] = [];

  for (;;) {
    if (steps++ >= maxSteps) {
      return crashed({ kind: "max-steps", steps, state: current }, 0, current, []);
    }

    const entry = registry.get(current);
    if (!entry || isComposite(entry.def)) {
      return crashed({ kind: "unresolved-target", from: current, target: current }, 0, current, []);
    }
    const def = entry.def;
    const scopePath = entry.scopePath;
    const previousScopeSet = new Set(previousScopePath);

    for (let i = scopePath.length - 1; i >= 0; i--) {
      const compositeId = scopePath[i]!;
      const compositeDef = registry.get(compositeId)?.def;
      const maxCycles =
        compositeDef && isComposite(compositeDef) ? compositeDef.maxCycles : undefined;
      if (maxCycles === undefined) continue;
      const count = previousScopeSet.has(compositeId) ? (cycleCounters.get(compositeId) ?? 0) : 0;
      if (count >= maxCycles) {
        return crashed(
          { kind: "cycle-limit", composite: compositeId, cycles: maxCycles },
          0,
          current,
          scopePath,
        );
      }
      cycleCounters.set(compositeId, count + 1);
    }
    previousScopePath = scopePath;

    const maxAttempts = (def.retries ?? 0) + 1;
    const timeoutMs = def.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let result: NodeResult | undefined;
    let target: string | undefined;
    let reason: CrashReason | undefined;
    let agentSessionId: string | undefined;
    let attempt = 0;
    // Usage-limit wait bookkeeping — per node visit, never per attempt:
    // waits consume no retry, so the wait budget spans every attempt of
    // this visit (docs/specs/_built/usage-limit-backoff/spec.md).
    let limitWaitedMs = 0;
    let limitProbes = 0;
    // What each `running` status records about the harness. Fixed for the visit.
    const runnerRecord = def.type === "agent" ? describeRunner(opts, def) : {};

    attemptLoop: for (attempt = 1; attempt <= maxAttempts; attempt++) {
      // Fixed once per outer attempt: every dispatch this attempt makes — the
      // first call and up to NUDGE_LIMIT nudges after it — spends down the
      // SAME remaining budget, so a nudge sequence can't multiply the
      // configured per-attempt timeout (docs/specs/_built/session-nudge/spec.md,
      // "Dispatch loop change").
      //
      // Usage-limit exception (same spec family, usage-limit-backoff D-7):
      // recomputed after every usage-limit wait, so a slept interval never
      // eats into the next dispatch's timeout — `timeoutMs` bounds a single
      // dispatch, never a wait.
      let deadline = Date.now() + timeoutMs;
      let nudgeAttempt = 0;

      for (;;) {
        const nudgeReason = nudgeAttempt > 0 ? reason?.kind : undefined;
        const info: DispatchInfo = {
          runId,
          validEvents: Object.keys(def.on ?? {}),
          hasFallback: def.next !== undefined,
          attempt,
          agentSessionId,
          previousFailure: reason,
          step: steps,
          rootDir,
        };
        const startedAt = Date.now();
        // Reset fresh per dispatch attempt (including each nudge) — a new
        // process gets a new progress snapshot, never carried over from a
        // previous attempt. See docs/specs/_built/agent-liveness/spec.md.
        let latestProgress: AgentProgress | undefined;
        const onProgress = (p: AgentProgress) => {
          latestProgress = p;
        };
        const runningStatus = (
          lastHeartbeat: number,
          limitBackoff?: { probe: number; nextAttemptAt: number; waitedMs: number },
        ): NodeStatus => ({
          phase: "running",
          attempt,
          startedAt,
          lastHeartbeat,
          agentSessionId,
          ...runnerRecord,
          ...(latestProgress
            ? {
                agentStepCount: latestProgress.stepCount,
                agentIdleMs: lastHeartbeat - latestProgress.at,
              }
            : {}),
          ...(nudgeAttempt > 0 ? { nudgeAttempt, nudgeReason } : {}),
          ...(limitBackoff ? { limitBackoff } : {}),
        });
        emit(runningStatus(startedAt), current, scopePath);
        // Live-runtime heartbeats: journal a refreshed `running` status while the
        // dispatch is open, so status/monitor can advance runtime and prove
        // liveness (spec: docs/specs/_built/live-runtime). unref'd — a pending
        // timer must never keep the process alive past the run's own exit.
        const heartbeat =
          heartbeatMs > 0
            ? setInterval(() => emit(runningStatus(Date.now()), current, scopePath), heartbeatMs)
            : undefined;
        heartbeat?.unref?.();

        try {
          const dispatch =
            def.type === "agent"
              ? requireAgentRunner(opts, def).run(
                  current,
                  // A copy: the runner never writes into the workflow.
                  { ...def, agent: effectiveAgent(def, opts.workflow.agent) },
                  handoff,
                  info,
                  onProgress,
                )
              : scriptRunner.run(current, def, handoff, baseDir, info);
          const raw = await withTimeout(dispatch, Math.max(0, deadline - Date.now()));
          heartbeat && clearInterval(heartbeat);

          if (!isNodeResult(raw)) {
            reason = { kind: "malformed-result" };
            continue attemptLoop;
          }
          agentSessionId = raw.agentSessionId ?? agentSessionId;
          // Bare-payload coercion (agent nodes only). A result without an
          // `event` field is the agent's raw payload, not an envelope —
          // wrap it so the payload always rides the reserved `output`
          // channel. Without this, a payload that itself carries an
          // `output` key hijacks the channel downstream (run 0a1b2ca3: a
          // hybrid `{behavior_ok, gaps, output: {summary}}` shipped the
          // summary as the payload and shadowed the passing verdict).
          // Routing is untouched: `resolveTarget` still reads `raw.event`,
          // and event-less results keep falling through `def.next`.
          const result_ =
            def.type === "agent" && raw.event === undefined ? ({ output: raw } as NodeResult) : raw;
          // outputType (agent leaves only) — a shape check on the payload,
          // run before `validate` so a validate script can read the output
          // without re-checking its shape
          // (docs/specs/_built/output-validation/spec.md, "Order"). Same inline
          // nudge form as no-transition below: this reason comes from a
          // return value, not a thrown AgentFailure, so the catch block's
          // isNudgeable path never sees it.
          const typeResult =
            def.type === "agent" && def.outputType
              ? def.outputType.safeParse(result_.output)
              : undefined;
          if (typeResult && !typeResult.success) {
            reason = { kind: "validation-failed", message: typeResult.message };
            if (agentSessionId && nudgeAttempt < NUDGE_LIMIT) {
              nudgeAttempt++;
              continue;
            }
            continue attemptLoop;
          }
          const validationError = def.validate?.(result_, handoff);
          if (validationError !== undefined) {
            reason = { kind: "validation-failed", message: validationError };
            // A validate rejection now nudges in-session first, same inline
            // form as the checks beside it — a return-value reason, so the
            // catch block's isNudgeable path never sees it. Up to
            // NUDGE_LIMIT nudges consume no retry; only the fallback to a
            // fresh attempt does
            // (docs/specs/_built/output-validation/spec.md, "Where this plugs
            // into the dispatch loop").
            if (agentSessionId && nudgeAttempt < NUDGE_LIMIT) {
              nudgeAttempt++;
              continue;
            }
            continue attemptLoop;
          }
          const resolved = resolveTarget(def, raw.event);
          if (resolved === undefined) {
            reason = { kind: "no-transition", state: current, event: raw.event };
            if (agentSessionId && nudgeAttempt < NUDGE_LIMIT) {
              nudgeAttempt++;
              continue;
            }
            continue attemptLoop;
          }

          result = result_;
          target = resolved;
          reason = undefined;
          break attemptLoop;
        } catch (err) {
          heartbeat && clearInterval(heartbeat);
          if (err instanceof TimeoutError) {
            reason = { kind: "timeout", elapsedMs: timeoutMs };
            continue attemptLoop;
          }
          if (isAgentFailure(err)) {
            agentSessionId = err.agentSessionId ?? agentSessionId;
            reason = err.crashReason ?? { kind: "runner-error", error: err.message };
          } else {
            reason = {
              kind: "runner-error",
              error: err instanceof Error ? err.message : String(err),
            };
          }
          if (isNudgeable(reason) && agentSessionId && nudgeAttempt < NUDGE_LIMIT) {
            nudgeAttempt++;
            continue;
          }
          // Usage-limit (docs/specs/_built/usage-limit-backoff/spec.md, Wait and
          // resume): a quota wall is not a failed attempt — it consumes no
          // retry. Sleep usageLimitRetryMs (heartbeating the wait), then
          // re-dispatch this same attempt; the existing
          // previousFailure/agentSessionId threading below is what makes the
          // runner resume the interrupted session. At the cap, the existing
          // crashed() path after the attempt loop records the last
          // usage-limit reason — attempt untouched, so the crash shows no
          // retry consumed.
          if (reason.kind === "usage-limit") {
            const retryMs = def.usageLimitRetryMs ?? DEFAULT_USAGE_LIMIT_RETRY_MS;
            const maxWaitMs = def.usageLimitMaxWaitMs ?? DEFAULT_USAGE_LIMIT_MAX_WAIT_MS;
            if (limitWaitedMs + retryMs > maxWaitMs) {
              break attemptLoop;
            }
            limitWaitedMs += retryMs;
            limitProbes++;
            const limitBackoff = {
              probe: limitProbes,
              nextAttemptAt: Date.now() + retryMs,
              waitedMs: limitWaitedMs,
            };
            // Journal the wait immediately (nudge-start precedent: not gated
            // behind a heartbeat cadence), then heartbeat it for as long as
            // it lasts, so status/monitor show the wait instead of silence.
            emit(runningStatus(Date.now(), limitBackoff), current, scopePath);
            const waitHeartbeat =
              heartbeatMs > 0
                ? setInterval(
                    () => emit(runningStatus(Date.now(), limitBackoff), current, scopePath),
                    heartbeatMs,
                  )
                : undefined;
            waitHeartbeat?.unref?.();
            await sleep(retryMs);
            waitHeartbeat && clearInterval(waitHeartbeat);
            deadline = Date.now() + timeoutMs;
            continue;
          }
          continue attemptLoop;
        }
      }
    }

    if (!result) {
      return crashed(reason!, attempt - 1, current, scopePath);
    }

    emit({ phase: "succeeded", result }, current, scopePath);
    trace.push({ state: current, scopePath, result, timestamp: Date.now() });
    handoff = result;

    // `target` is always set alongside `result` in the success branch above.
    const nextTarget = target!;
    if (nextTarget === DONE) {
      // Run end marker: the run machine's terminal transition — the last
      // journal line on success. A crashed run never reaches here, so it has
      // no end marker; the crashing leaf's own `crashed` emit is its last.
      emit({ phase: "succeeded", result }, DONE, []);
      return { runId, trace, node: { phase: "succeeded", result } };
    }
    // Both sentinel checks must sit strictly before the unresolved-target
    // guard below — FAILED, like DONE, has no registry entry, so checked
    // after the guard every FAILED-routed dispatch would crash as
    // unresolved-target instead of grading as failed.
    if (nextTarget === FAILED) {
      emit({ phase: "failed", result }, FAILED, []);
      return { runId, trace, node: { phase: "failed", result } };
    }
    if (!registry.has(nextTarget)) {
      return crashed(
        { kind: "unresolved-target", from: current, target: nextTarget },
        attempt,
        current,
        scopePath,
      );
    }
    current = enter(registry, nextTarget);
  }
}

/** A named runner never falls back to the default one. */
export function selectRunner(
  opts: Pick<RunOptions, "agentRunner" | "agentRunners">,
  def: AgentStateDef,
): AgentRunner | undefined {
  if (def.runner === undefined) return opts.agentRunner;
  const { agentRunners = {} } = opts;
  return Object.hasOwn(agentRunners, def.runner) ? agentRunners[def.runner] : undefined;
}

function requireAgentRunner(opts: RunOptions, def: AgentStateDef): AgentRunner {
  const runner = selectRunner(opts, def);
  if (runner) return runner;
  throw new Error(
    def.runner === undefined
      ? "Workflow contains an agent node but no agentRunner was provided"
      : `Agent node names runner "${def.runner}" but agentRunners has no such entry`,
  );
}

function describeRunner(
  opts: RunOptions,
  def: AgentStateDef,
): { runner?: string; runnerKind?: AgentRunnerKind } {
  const kind = selectRunner(opts, def)?.kind;
  return {
    ...(def.runner === undefined ? {} : { runner: def.runner }),
    ...(kind === undefined ? {} : { runnerKind: kind }),
  };
}
