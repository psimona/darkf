import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { withoutBackplaneTokenInProcess } from "../core/backplane-env.ts";
import {
  type AgentProgress,
  type AgentRunner,
  type AgentRunnerKind,
  type AgentStateDef,
  type AgentUsageBody,
  buildRegistry,
  type CrashReason,
  type DispatchInfo,
  DONE,
  DuplicateStateIdError,
  effectiveAgent,
  enter,
  FAILED,
  type FileRef,
  isAgentFailure,
  isComposite,
  isNodeResult,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  type LogBody,
  type NodeResult,
  RecordType,
  type RegistryEntry,
  type RejectReason,
  type RunResult,
  resolveTarget,
  type ScriptRunner,
  type StepTrace,
  type SupervisorSignal,
  toWorkflowShape,
  validateWorkflow,
  type WorkflowDef,
  type WorkflowTick,
} from "../core/index.ts";
import {
  dispatchDirs as dispatchDirsFor,
  journalFile,
  processDir,
  runDir as runDirPath,
  scriptsDir as scriptsDirPath,
} from "../core/run-paths.ts";
import { createArtifactsWriter } from "./artifacts-writer.ts";
import { createHandoffWriter } from "./handoff-writer.ts";
import { createJournalWriter } from "./journal-writer.ts";
import { createNodeRecorder } from "./node-recorder.ts";
import { createUsageReader } from "./usage-reader.ts";

function mergeUsage(
  total: AgentUsageBody | undefined,
  step: AgentUsageBody | undefined,
): AgentUsageBody | undefined {
  if (step === undefined) return total;
  if (total === undefined) return step;
  return {
    inputTokens: total.inputTokens + step.inputTokens,
    outputTokens: total.outputTokens + step.outputTokens,
    ...(total.reasoningTokens !== undefined || step.reasoningTokens !== undefined
      ? { reasoningTokens: (total.reasoningTokens ?? 0) + (step.reasoningTokens ?? 0) }
      : {}),
    ...(total.cachedInputTokens !== undefined || step.cachedInputTokens !== undefined
      ? { cachedInputTokens: (total.cachedInputTokens ?? 0) + (step.cachedInputTokens ?? 0) }
      : {}),
    ...(total.costUsd !== undefined || step.costUsd !== undefined
      ? { costUsd: (total.costUsd ?? 0) + (step.costUsd ?? 0) }
      : {}),
  };
}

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
  async run(_id, def, handoff, scriptsDir, info) {
    const url = pathToFileURL(`${scriptsDir}/${def.file}`).href;
    // Scripts get the DispatchInfo too — `info.cwd` is the invocation
    // directory a script acts in (spawn builds, read files) without
    // hardcoding its location, and `info.runDir` locates the run's own files
    // even from a linked worktree. The backplane token is not in the
    // script's environment.
    return await withoutBackplaneTokenInProcess(async (): Promise<NodeResult> => {
      const mod = await import(url);
      const fn = mod.default as (
        handoff: NodeResult,
        info: DispatchInfo,
      ) => NodeResult | Promise<NodeResult>;
      return await fn(handoff, info);
    });
  },
};

/**
 * The engine's node writer: what run() hands the run's node functions when
 * a dispatch attempt opens (docs/specs/_built/journal/design.md, "Node
 * functions"). A node hands its checked-in references and its rejections
 * back through it — no raw append sits on it, so a node still cannot write
 * a journal line by hand (REQ-1, D-14). The engine stamps every hand-over
 * with the dispatch's own tick.
 */
export interface NodeWriter {
  /** A checked-in file: the visit's one `artifacts` record names its `FileRef` (REQ-7). */
  checkIn(ref: FileRef): void;
  /** A file the node did not record: the engine journals the reason (REQ-17, NFR-4). */
  reject(reason: RejectReason, path?: string): void;
  /**
   * A log line: the engine journals it as a `log` record on the visit's
   * tick, with the time of the call (REQ-14, D-9). The body is the only
   * record body a node fills (REQ-14); the kit's `log` function cuts the
   * message to its 512-byte cap before it hands the body over (NFR-2).
   */
  log(body: LogBody): void;
}

/**
 * The node functions of a run: the kit's `log` and `checkInArtifact`. They
 * run in the engine's process (D-14) and reach the journal only through the
 * node writer the engine hands them, so the records of a node go through
 * the engine writer at one point in the process (REQ-1, design.md "Node
 * functions"). Injected like the runners are.
 */
export interface NodeFunctions {
  /** The engine hands its node writer once per attempt of a dispatch. */
  bind(writer: NodeWriter): void;
}

export interface RunOptions {
  workflow: WorkflowDef;
  /** Seed handed to the first node's dispatch, in place of a predecessor's result. Same shape as every other handoff — no special-casing. Default `{}`. */
  input?: NodeResult;
  /** Default runner, for agent states that name none. */
  agentRunner?: AgentRunner;
  /** Runners an agent state selects by name through `AgentStateDef.runner`. */
  agentRunners?: Record<string, AgentRunner>;
  scriptRunner?: ScriptRunner;
  /**
   * The run's node functions — the kit's `log` and `checkInArtifact`. run()
   * binds them to the engine's node writer for every dispatch attempt; a
   * workflow calls the functions and never sees the writer (REQ-1,
   * design.md "Node functions").
   */
  nodeFunctions?: NodeFunctions;
  /** Live-runtime heartbeat cadence for open dispatches (default 30s, 0 disables). */
  heartbeatMs?: number;
  maxSteps?: number;
  /**
   * Fires the typed `JournalRecord` of every journal line, live, as the
   * engine writes it (REQ-1). This replaces the erased event objects the
   * engine used to hand out — see docs/specs/_built/journal/design.md, "onEvent".
   */
  onEvent?: (record: KnownJournalRecord) => void;
  /** The invocation directory: scripts and agent runners act here (path-model REQ-1). Default: the process cwd. */
  cwd?: string;
  /**
   * The main repository root that holds `.darkf/` (path-model REQ-3) — next
   * to the main `.git` even when `cwd` is a linked worktree. Default: `cwd`,
   * the no-repository fallback (A-3); a caller that resolves the roots — the
   * CLI, through `kit/registry.ts` — always passes it. Every run always
   * journals to `<darkfRoot>/.darkf/run/<runId>/record/journal.jsonl` — not
   * optional.
   */
  darkfRoot?: string;
  /** Folder holding `workflow.ts`; the script folder derives as `<workflowDir>/scripts` (path-model REQ-9). Default: `cwd`. */
  workflowDir?: string;
  /** Run identifier. A UUID when omitted. Honored by callers that must key external state (e.g. `darkf-cli`'s registry entry) to the run's own journal directory. */
  runId?: string;
  /**
   * The run's own message — the CLI's `[message]` argument. Stored in the
   * `workflow-start` body (REQ-2); the first dispatch's seed stays `input`.
   */
  message?: string;
  /**
   * The git remote of the repository the run works in, without its
   * credentials (REQ-2). The caller resolves the root git repository of the
   * run's working directory and reads its remote — `runCmd`/`workerCmd`,
   * design.md "Writing the workflow-start record (engine)" — and passes it
   * here; absent when there is none.
   */
  repositoryRemote?: string;
  /**
   * The git state of the workflow source (REQ-2): the `HEAD` commit, and
   * whether the source differs from it or no commit exists. The caller reads
   * it and passes it here. A source outside a git repository — or a caller
   * that could not read the state — passes none, and the record shows a
   * dirty source with no commit (design.md, "Failure Behavior").
   */
  source?: { commit?: string; dirty: boolean };
  /**
   * The session that launched the run (supervisor-session). The caller
   * detects it at launch and passes it here; absent when the shell carried no
   * harness signal or the user config opted out.
   */
  supervisor?: SupervisorSignal;
}

export async function run(opts: RunOptions): Promise<RunResult> {
  const runId = opts.runId ?? crypto.randomUUID();
  const trace: StepTrace[] = [];
  let handoff: NodeResult = opts.input ?? {};
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const scriptRunner = opts.scriptRunner ?? defaultScriptRunner;
  // The public roots of the run (path-model REQ-1): the invocation cwd, the
  // main repository root that holds `.darkf/`, and the workflow's folder.
  const cwd = opts.cwd ?? process.cwd();
  const darkfRoot = opts.darkfRoot ?? cwd;
  const workflowDir = opts.workflowDir ?? cwd;
  // The workflow's script folder, derived by the one path module (REQ-9).
  const scripts = scriptsDirPath(workflowDir);

  // Every run path comes from the run paths module — the one source (D-19,
  // docs/specs/_built/journal/design.md, "Run paths (core)").
  const runDir = runDirPath(darkfRoot, runId);
  // The journal writer: the engine's one append point (D-14, NFR-1). The
  // Node recorder builds the dispatch loop's lifecycle records (REQ-3) and
  // hands each one to `emitRecord`, which queues it on the writer and fires
  // the live `onEvent` observer — the journal file and the stream carry the
  // same records. A workflow never sees either, so it cannot write a
  // journal line (REQ-1).
  const writer = createJournalWriter(journalFile(darkfRoot, runId));
  const emitRecord = (record: KnownJournalRecord): void => {
    writer.append(record);
    opts.onEvent?.(record);
  };
  const recorder = createNodeRecorder(emitRecord);
  // The Script handoff writer: at visit end it puts the visit's handoff
  // where REQ-15 stores it and journals the `handoff` record with its
  // `FileRef` (design.md, "Ending a leaf visit (engine)", step 2). Its
  // records ride the same emit point, its markers the same reject point.
  const handoffs = createHandoffWriter(darkfRoot, runId, {
    emit: emitRecord,
    reject: (reason, ref) => writer.reject(reason, ref),
  });
  // The Artifacts writer: at visit end it journals the visit's one
  // `artifacts` record from the references the check-in helper handed over
  // (REQ-7, design.md "Ending a leaf visit (engine)", step 3), and names
  // `file-missing` for a checked-in file that is gone by visit end
  // (REQ-17). Its records ride the same emit point, its markers the same
  // reject point as the handoff writer's.
  const artifacts = createArtifactsWriter(darkfRoot, runId, {
    emit: emitRecord,
    reject: (reason, ref) => writer.reject(reason, ref),
  });
  // The Usage reader: when the run advances on from an agent node it
  // journals the accepted attempt's `agent-usage` record from the usage the
  // runner reported in `NodeResult.usage` (REQ-16, design.md "Agent usage
  // (kit runners and engine)"). Its records ride the same emit point.
  const usageReader = createUsageReader({ emit: emitRecord });
  const dispatchDirs = dispatchDirsFor(darkfRoot, runId);
  // The run lays its own tree out at start (REQ-5, REQ-11): every folder of
  // the run directory exists from the first journal line on, and each
  // writer owns files, not folders. The pid and the process log wait for
  // their writer.
  for (const dir of [
    runDir,
    processDir(darkfRoot, runId),
    dispatchDirs.handoff,
    dispatchDirs.artifacts,
    dispatchDirs.scratch,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  /**
   * Settle the journal queue before the run returns. The journal is the
   * authoritative record of the run (REQ-8), so `run-end` and every queued
   * record must be on disk — or replaced by a `record-rejected` marker — by
   * the time the caller sees the outcome (D-24). Each pending write settles
   * within the writer's guard (NFR-1); the outcome is already decided, so
   * the wait never changes it (D-16). Called on every exit of `run()`.
   */
  function settleJournal(): Promise<void> {
    return writer.flush();
  }

  async function crashed(
    reason: CrashReason,
    attempt: number,
    state: string,
    scopePath: string[],
    visit?: { step: number },
  ): Promise<RunResult> {
    const at = Date.now();
    // A crashing visit closes with `node-crashed`; the run itself always
    // ends with `run-end` (REQ-3, D-24). Run-level guards crash without a
    // visit — they carry only the run-end record.
    if (visit) {
      recorder.crashed({ at, path: [...scopePath, state], step: visit.step, attempt }, reason);
    }
    recorder.runEnded("crashed", at);
    await settleJournal();
    return { runId, trace, node: { phase: "crashed", reason, attempt } };
  }

  // The run's own begin transition is the `workflow-start` record — line 1
  // of the journal, written before the registry build so a run that dies
  // there still has it (REQ-2). Its tick is the run-level tick: the empty
  // path, step 0, attempt 0 (REQ-2). The body carries the run's identity
  // (REQ-2): the format version of the record registry and the run layout
  // (D-12), the run id, the process, the caller's message, the git state of
  // the workflow source and the flow of the workflow as its shape (REQ-4) —
  // the shape is all of `workflow.ts` the journal holds. The git facts come
  // from the caller (design.md, "Writing the workflow-start record
  // (engine)"); a caller that read none passes none, and the body shows a
  // dirty source with no commit.
  emitRecord({
    type: RecordType.WorkflowStart,
    tick: { at: Date.now(), path: [], step: 0, attempt: 0 },
    body: {
      formatVersion: JOURNAL_FORMAT_VERSION,
      runId,
      pid: process.pid,
      ...(opts.message !== undefined ? { message: opts.message } : {}),
      ...(opts.repositoryRemote !== undefined ? { repositoryRemote: opts.repositoryRemote } : {}),
      source: opts.source ?? { dirty: true },
      shape: toWorkflowShape(opts.workflow),
      ...(opts.supervisor !== undefined
        ? {
            supervisorSessionId: opts.supervisor.sessionId,
            supervisorHarness: opts.supervisor.harness,
          }
        : {}),
    },
  });

  let registry: Map<string, RegistryEntry>;
  try {
    registry = buildRegistry(opts.workflow);
  } catch (err) {
    if (err instanceof DuplicateStateIdError) {
      return await crashed({ kind: "duplicate-id", id: err.id }, 0, err.id, []);
    }
    throw err;
  }

  const validationErrors = validateWorkflow(registry, opts.workflow, {
    names: Object.keys(opts.agentRunners ?? {}),
    hasDefault: opts.agentRunner !== undefined,
  });
  if (validationErrors.length > 0) {
    return await crashed(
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
      return await crashed({ kind: "max-steps", steps, state: current }, 0, current, []);
    }

    const entry = registry.get(current);
    if (!entry || isComposite(entry.def)) {
      return await crashed(
        { kind: "unresolved-target", from: current, target: current },
        0,
        current,
        [],
      );
    }
    const def = entry.def;
    const scopePath = entry.scopePath;
    // The step counter already counted this visit (`steps++` in the guard
    // above); capture it so every journal record and every DispatchInfo of
    // this visit carries the same step, constant across the visit's attempts.
    const visitStep = steps;
    const previousScopeSet = new Set(previousScopePath);

    for (let i = scopePath.length - 1; i >= 0; i--) {
      const compositeId = scopePath[i]!;
      const compositeDef = registry.get(compositeId)?.def;
      const maxCycles =
        compositeDef && isComposite(compositeDef) ? compositeDef.maxCycles : undefined;
      if (maxCycles === undefined) continue;
      const count = previousScopeSet.has(compositeId) ? (cycleCounters.get(compositeId) ?? 0) : 0;
      if (count >= maxCycles) {
        return await crashed(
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
    // The runner fields the `node-started` body records. Fixed for the visit.
    const runnerRecord = def.type === "agent" ? describeRunner(opts, def) : {};
    // The visit's effective `agent` settings (the per-node-runner rule),
    // computed once per visit (agent-telemetry REQ-1, design.md "Recording
    // the model at dispatch"): the state's own bag merged with the workflow
    // default for a default-runner state. The model on the open-visit record
    // and the bag the runner dispatches with read this one computation, so
    // the record cannot disagree with what the runner received. Each attempt
    // still dispatches its own copy of the bag: a runner writing into it
    // reaches neither the workflow nor the next attempt.
    const agentBag = def.type === "agent" ? effectiveAgent(def, opts.workflow.agent) : undefined;
    const agentModel =
      typeof agentBag?.model === "string" && agentBag.model !== "" ? agentBag.model : undefined;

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
      // The visit's tick: the node path with the leaf last, the leaf visit
      // counter constant across the visit's attempts, the attempt per
      // dispatch (REQ-2, D-5, D-8).
      const visitTick = (at: number): WorkflowTick => ({
        at,
        path: [...scopePath, current],
        step: visitStep,
        attempt,
      });
      // The node functions run in this process (D-14): the attempt hands
      // them the engine's node writer, so a check-in or a rejection a node
      // reports enters the journal at the one append point, stamped with
      // this visit's tick (REQ-1, design.md "Node functions").
      opts.nodeFunctions?.bind({
        checkIn: (ref) => artifacts.checkIn(ref, visitTick(Date.now())),
        reject: (reason, path) =>
          writer.reject(reason, {
            ...(path !== undefined ? { path } : {}),
            tick: visitTick(Date.now()),
          }),
        // The kit's `log` hands the body of a `log` record over (REQ-14,
        // D-9); the engine stamps the visit's tick with the time of the
        // call and rides the same emit point — the journal file and the
        // live `onEvent` stream carry it like every other record.
        log: (body) => emitRecord({ type: RecordType.Log, tick: visitTick(Date.now()), body }),
      });

      // A nudge is another dispatch inside the same accepted attempt. Sum
      // the usage it already spent so the attempt's record covers the whole
      // session turn, not only the final continuation.
      let attemptUsage: AgentUsageBody | undefined;
      for (;;) {
        const info: DispatchInfo = {
          runId,
          validEvents: Object.keys(def.on ?? {}),
          hasFallback: def.next !== undefined,
          attempt,
          agentSessionId,
          previousFailure: reason,
          step: visitStep,
          cwd,
          runDir,
          // The three run folders a dispatch may write into, filled from the
          // path module (REQ-7). No `workspace` key and no `rootDir`/
          // `storageRoot`: the folder is `scratch/` (REQ-8, REQ-11, D-7),
          // the invocation directory is `cwd`, and the run's own folder is
          // `runDir`.
          dirs: dispatchDirs,
        };
        const startedAt = Date.now();
        // Reset fresh per dispatch attempt (including each nudge) — a new
        // process gets a new progress snapshot, never carried over from a
        // previous attempt. See docs/specs/_built/agent-liveness/spec.md.
        let latestProgress: AgentProgress | undefined;
        const onProgress = (p: AgentProgress) => {
          latestProgress = p;
        };
        // The dispatch opens the visit with the runner fields and the
        // session id (REQ-3); a nudge re-entry marks itself on the open
        // visit instead — it refreshes, and never opens a new one. `reason`
        // is the failure the nudge re-enters from; always set when
        // `nudgeAttempt > 0`.
        if (nudgeAttempt > 0) {
          recorder.nudged(visitTick(startedAt), reason!);
        } else {
          recorder.opened(visitTick(startedAt), {
            ...runnerRecord,
            ...(agentModel !== undefined ? { model: agentModel } : {}),
            ...(agentSessionId !== undefined ? { agentSessionId } : {}),
          });
        }
        // Live-runtime heartbeats: the engine writes a `heartbeat` at
        // `heartbeatMs` while the dispatch is open; the body carries the
        // newest progress of the agent (REQ-3, D-25). A heartbeat refreshes
        // the open visit and opens no new one. unref'd — a pending timer
        // must never keep the process alive past the run's own exit.
        const heartbeat =
          heartbeatMs > 0
            ? setInterval(() => {
                const at = Date.now();
                recorder.heartbeat(visitTick(at), {
                  ...(latestProgress ? { agentStepCount: latestProgress.stepCount } : {}),
                  ...(latestProgress ? { agentIdleMs: at - latestProgress.at } : {}),
                });
              }, heartbeatMs)
            : undefined;
        heartbeat?.unref?.();

        try {
          const dispatch =
            def.type === "agent"
              ? requireAgentRunner(opts, def).run(
                  current,
                  // A copy: the runner never writes into the workflow. The bag
                  // is the visit's one computation — this spread is the
                  // attempt's own copy of it.
                  { ...def, agent: { ...agentBag } },
                  handoff,
                  info,
                  onProgress,
                )
              : scriptRunner.run(current, def, handoff, scripts, info);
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
              attemptUsage = mergeUsage(attemptUsage, result_.usage);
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
              attemptUsage = mergeUsage(attemptUsage, result_.usage);
              nudgeAttempt++;
              continue;
            }
            continue attemptLoop;
          }
          const resolved = resolveTarget(def, raw.event);
          if (resolved === undefined) {
            reason = { kind: "no-transition", state: current, event: raw.event };
            if (agentSessionId && nudgeAttempt < NUDGE_LIMIT) {
              attemptUsage = mergeUsage(attemptUsage, result_.usage);
              nudgeAttempt++;
              continue;
            }
            continue attemptLoop;
          }

          result = attemptUsage
            ? { ...result_, usage: mergeUsage(attemptUsage, result_.usage) }
            : result_;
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
              detail: reason.detail,
            };
            // Journal the wait immediately (nudge-start precedent: not gated
            // behind a heartbeat cadence), then re-mark it at the heartbeat
            // cadence for as long as it lasts, so status/monitor show the
            // wait instead of silence. A wait-marker refreshes the open
            // visit and opens no new one (REQ-3, D-25).
            recorder.waited(visitTick(Date.now()), limitBackoff);
            const waitHeartbeat =
              heartbeatMs > 0
                ? setInterval(
                    () => recorder.waited(visitTick(Date.now()), limitBackoff),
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
      return await crashed(reason!, attempt - 1, current, scopePath, { step: visitStep });
    }

    // The visit closes with its verdict and the routing event (REQ-3): a
    // `[-]`-routed result is a failed verdict — the failure terminal grades
    // it (docs/specs/_built/failed-terminal) — every other routed result
    // closes the visit succeeded.
    recorder.closed(
      { at: Date.now(), path: [...scopePath, current], step: visitStep, attempt },
      target === FAILED ? "failed" : "succeeded",
      result,
    );
    // Agent usage (docs/specs/_built/journal/design.md, "Agent usage (kit runners
    // and engine)", REQ-16): the run advances on from an agent node, so the
    // accepted attempt's usage — what the runner reported in
    // `NodeResult.usage` — becomes the attempt's one `agent-usage` record,
    // stamped with the visit's tick and the accepted attempt (D-8). A
    // runner that reported none writes none; the reader checks the fields
    // where it reads them, and a report it cannot fill the body with
    // writes no record.
    if (def.type === "agent") {
      usageReader.record(
        { at: Date.now(), path: [...scopePath, current], step: visitStep, attempt },
        result.usage,
      );
    }
    // The usage rides no handoff: the engine strips it before the result
    // becomes the next node's handoff (design.md, "Dispatch data"). The
    // journal already holds the record; nothing downstream reads the field.
    if (result.usage !== undefined) {
      const { usage: _reported, ...withoutUsage } = result;
      result = withoutUsage;
    }
    trace.push({ state: current, scopePath, result, timestamp: Date.now() });
    handoff = result;

    // Ending a leaf visit (docs/specs/_built/journal/design.md, "Ending a leaf
    // visit (engine)", step 2): after the terminal record, the visit's
    // handoff. A script's result becomes the visit's handoff file — the
    // engine writes `{event, output}` to
    // `record/handoff/<step>-<node>.<attempt>.json` and journals the
    // `handoff` record with its `FileRef` (REQ-15, D-22). An agent wrote
    // its own file there, and the engine hashes it and journals the same
    // record. The file that is not there is not recorded — a
    // `record-rejected` marker names `file-missing` (REQ-17). Neither ever
    // throws: the run goes on with the same outcome (D-16).
    const handoffTick: WorkflowTick = {
      at: Date.now(),
      path: [...scopePath, current],
      step: visitStep,
      attempt,
    };
    if (def.type === "script") {
      await handoffs.writeScriptHandoff(handoffTick, result);
    } else {
      await handoffs.recordAgentHandoff(handoffTick);
    }
    // Ending a leaf visit (docs/specs/_built/journal/design.md, "Ending a leaf
    // visit (engine)", step 3): one `artifacts` record for the visit, with
    // the `FileRef` of every file the visit checked in and that is still
    // there. A checked-in file that is gone by visit end is not recorded —
    // a `record-rejected` marker names `file-missing` (REQ-7, REQ-17).
    // Neither ever throws: the run goes on with the same outcome (D-16).
    await artifacts.recordVisit(handoffTick);

    // `target` is always set alongside `result` in the success branch above.
    const nextTarget = target!;
    if (nextTarget === DONE) {
      // Run end: the run machine's terminal transition — `run-end` with the
      // outcome (REQ-3, D-24), the journal's last record on success. A
      // crashed run never reaches here; its `node-crashed` record and its
      // own `run-end` close it in `crashed()` above.
      recorder.runEnded("succeeded", Date.now());
      await settleJournal();
      return { runId, trace, node: { phase: "succeeded", result } };
    }
    // Both sentinel checks must sit strictly before the unresolved-target
    // guard below — FAILED, like DONE, has no registry entry, so checked
    // after the guard every FAILED-routed dispatch would crash as
    // unresolved-target instead of grading as failed.
    if (nextTarget === FAILED) {
      recorder.runEnded("failed", Date.now());
      await settleJournal();
      return { runId, trace, node: { phase: "failed", result } };
    }
    if (!registry.has(nextTarget)) {
      return await crashed(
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
