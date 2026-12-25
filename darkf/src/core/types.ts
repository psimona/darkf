import { z } from "zod";
import type { WorkflowValidationError } from "./graph.ts";
import type { AgentUsageBody } from "./usage.ts";

// What a leaf node's dispatch produces when it succeeds. This is also the
// ONLY data a node ever receives from its predecessor — see `handoff` on
// DispatchInfo. There is no separate accumulating context: if a value needs
// to survive past the very next node, some node's own code must choose to
// re-emit it in its own `output`. See PHILOSOPHY.md.
export interface NodeResult {
  event?: string;
  output?: unknown;
  /**
   * Opaque harness-native session/thread id, meaningful only to the runner
   * that returned it. The engine carries it forward into `DispatchInfo` on
   * the next retry attempt of this same node, so a stateless runner can
   * resume the same session instead of starting fresh — darkf-core never
   * interprets or persists it beyond that.
   */
  agentSessionId?: string;
  /**
   * The usage of one agent attempt, as the harness reported it (REQ-16).
   * A runner sets it; the engine writes one `agent-usage` record from it and
   * strips it before the result becomes the next node's handoff
   * (docs/specs/_built/journal/design.md, "Dispatch data").
   */
  usage?: AgentUsageBody;
}

// Same shape as the NodeResult interface above, one level of runtime
// checking added. Non-strict on purpose: extra fields pass, the same as the
// hand-rolled check this replaced. One deliberate behavior change: an array
// now fails, where the hand-rolled check let it through
// (docs/specs/_built/output-validation/spec.md, "Extending `isNodeResult` to the
// same pattern").
const NodeResultSchema = z.object({
  event: z.string().optional(),
  output: z.unknown().optional(),
  agentSessionId: z.string().optional(),
  // Passes through unchecked: the engine checks the usage fields where it
  // reads them, when it writes the `agent-usage` record (REQ-16).
  usage: z.unknown().optional(),
});

export function isNodeResult(value: unknown): value is NodeResult {
  return NodeResultSchema.safeParse(value).success;
}

// Sentinel target meaning "the whole workflow completed its work". Renders
// as mermaid's own end pseudostate.
export const DONE = "[*]" as const;
// Sentinel target meaning "the graph gave up — it could not proceed". Mirrors
// DONE's pseudostate notation; `mermaid.ts` special-cases it the same way,
// since `[-]` has no built-in meaning to stateDiagram-v2 the way `[*]` does.
export const FAILED = "[-]" as const;
// Deprecated alias — kept only for a consumer repo's give-up edges, which still
// route to EXIT on its own schedule (docs/specs/_built/failed-terminal/spec.md).
// Removed in the same change that lands the `run_failure` node + retarget
// table there; any surviving `EXIT` import then fails to compile.
export { DONE as EXIT };

export type Target = string;

export interface BaseLeafDef {
  /**
   * Display title of the state. The journal's `WorkflowShape` records it —
   * a shape node shows this when present, else its id
   * (docs/specs/_built/journal/design.md, "Domain Types", REQ-4).
   */
  title?: string;
  on?: Record<string, Target>;
  next?: Target;
  /** Bounded re-dispatch attempts after a crash, before giving up. Default 0 (no retry). Leaf-only. */
  retries?: number;
  /** Engine-enforced ceiling on one dispatch attempt. Default 1h. */
  timeoutMs?: number;
  /** Fixed interval between usage-limit re-probes after a provider quota wall. Default 30 min. See docs/specs/_built/usage-limit-backoff/spec.md. */
  usageLimitRetryMs?: number;
  /** Total wait budget per node visit for usage-limit backoff. At the cap the run crashes with the last usage-limit reason. Default 24h. */
  usageLimitMaxWaitMs?: number;
  /**
   * Plain code check run against a well-formed NodeResult before it's accepted
   * as `succeeded`. Return a failure message to reject it, or undefined to
   * accept. A rejection consumes a retry attempt exactly like a runner crash.
   */
  validate?: (result: NodeResult, handoff: NodeResult) => string | undefined;
}

export interface AgentStateDef extends BaseLeafDef {
  type: "agent";
  prompt: string;
  agent?: Record<string, unknown>;
  /** Key into the workflow's `agentRunners`. Absent: the default `agentRunner`. */
  runner?: string;
  outputType?: OutputSchema; // checks result.output, before `validate` runs
}

export interface OutputSchema {
  safeParse(value: unknown): { success: true } | { success: false; message: string };
}

export interface ScriptStateDef extends BaseLeafDef {
  type: "script";
  file: string;
}

// Pure organizational nesting — no on/next of its own. The engine only ever executes leaves.
export interface CompositeStateDef {
  /** Same meaning as on a leaf: the display title for the journal shape. */
  title?: string;
  initial: string;
  states: Record<string, StateDef>;
  /**
   * Opt-in circuit breaker: max leaf dispatches anywhere in this composite's
   * subtree during one continuous pass through it. Unlike a leaf's `retries`
   * (bounded reattempts of one dispatch), this bounds a runaway loop that
   * spans multiple leaves (e.g. two nodes flapping between each other)
   * without ever tripping a per-dispatch timeout. Resets whenever execution
   * re-enters this composite after having left it (dispatched some leaf
   * outside its subtree in between) — a workflow that's re-entered once per
   * item processed (e.g. once per scope in a multi-scope build phase) gets
   * this budget fresh each time, not accumulated across unrelated passes.
   * Undefined = no scoped limit; the engine-wide `maxSteps` remains the
   * unconditional backstop regardless.
   */
  maxCycles?: number;
}

export type StateDef = AgentStateDef | ScriptStateDef | CompositeStateDef;

export interface WorkflowDef {
  initial: string;
  states: Record<string, StateDef>;
  /** Default `agent` bag for states on the default runner. */
  agent?: Record<string, unknown>;
}

export function isComposite(def: StateDef): def is CompositeStateDef {
  return "states" in def;
}

// The three folders of the run directory a dispatch may write into. The
// engine fills them from the run paths — the one source of every run path;
// a runner or script never assembles a run path by hand (D-19).
export interface DispatchDirs {
  /** Where this visit's handoff file goes (REQ-15). */
  handoff: string;
  /** Where the check-in helper copies checked-in files (REQ-7). */
  artifacts: string;
  /** The workflow's scratch space. The engine never reads this folder (D-18). */
  scratch: string;
}

// What a leaf gets alongside its own def/ctx on every dispatch attempt.
// `validEvents` + `hasFallback` are how a runner does options-injection/
// classification — e.g. an LLM harness can constrain its structured output or
// list choices in the prompt. `agentSessionId` is never generated or stored by
// darkf-core — it's only ever a value a runner itself returned via a prior
// attempt's NodeResult, relayed back so a stateless runner can resume the
// same harness-native session rather than starting fresh. `previousFailure`
// is what rejected the previous attempt, letting a runner build a repair
// turn (e.g. resume the session and add a corrective prompt) on its own.
export interface DispatchInfo {
  runId: string;
  validEvents: string[];
  hasFallback: boolean;
  attempt: number;
  agentSessionId?: string;
  previousFailure?: CrashReason;
  /**
   * The engine's own step counter for this node's current visit — constant
   * across every retry attempt of that visit. Combined with `runDir`, this
   * is what a runner needs to compute a deterministic path under the run
   * directory for its own artifacts (e.g. `darkf-cli`'s agent-handoff file
   * convention), with no in-memory visit map of its own.
   */
  step: number;
  /**
   * The invocation cwd (path-model REQ-7): the working directory a runner or
   * script acts in — the directory the run was launched from, possibly a
   * linked worktree. A script node runs with `cwd` set to this (REQ-9).
   */
  cwd: string;
  /**
   * The run's own folder: `<darkfRoot>/.darkf/run/<runId>/` (path-model
   * REQ-4, D-5). It locates the run's stored files — the journal, the
   * handoff files, the checked-in artifacts — even when `cwd` is a linked
   * worktree and `darkfRoot` is the main checkout.
   */
  runDir: string;
  /**
   * The run's dispatch folders: this visit's handoff folder (REQ-15), the
   * check-in folder for artifacts (REQ-7) and the workflow's scratch space.
   * Absolute paths — a runner joins only the file name onto them.
   */
  dirs: DispatchDirs;
}

// Open literal union (`LiteralUnion` idiom): the `(string & {})` branch
// stops TypeScript collapsing this back down to plain `string` the way
// `"claude-code" | "opencode" | string` would on its own — an editor still
// autocompletes/typo-catches the two built-ins, but a third-party runner's
// own string still typechecks.
export type AgentRunnerKind = "claude-code" | "opencode" | (string & {});

/**
 * Incremental liveness signal a runner may report via `AgentRunner.run`'s
 * optional `onProgress` callback, throttled to roughly once per 30s —
 * see docs/specs/_built/agent-liveness/spec.md. The engine owns the journal: a
 * runner only ever reports its latest snapshot, never writes anything
 * itself.
 */
export interface AgentProgress {
  /** When this snapshot was taken. */
  at: number;
  /** Cumulative step-level events seen so far this dispatch attempt. */
  stepCount: number;
  /** The most recent event's raw type string — runner-defined (e.g.
   *  opencode's `"step-finish"`), display-only. */
  lastEvent: string;
}

/** One model id a runner does not recognize, and why. */
export interface ModelWarning {
  model: string;
  message: string;
}

export interface AgentRunner {
  /** Self-identification (e.g. `"opencode"`, `"claude-code"`), set once per
   *  runner implementation. Read by darkf-cli at run-start time to record
   *  which runner executed a run; absent for runners that don't identify
   *  themselves. */
  kind?: AgentRunnerKind;
  /**
   * Optional advisory check, used by `darkf validate`: which of these model
   * ids does this harness not recognize? Never called during a run, and must
   * not call a model. Throw when the check itself cannot be done. `cwd` is
   * the invocation directory the check runs in (path-model REQ-1).
   */
  checkModels?(models: string[], cwd: string): Promise<ModelWarning[]>;
  run(
    id: string,
    def: AgentStateDef,
    handoff: NodeResult,
    info: DispatchInfo,
    onProgress?: (progress: AgentProgress) => void,
  ): Promise<NodeResult>;
}

export interface ScriptRunner {
  run(
    id: string,
    def: ScriptStateDef,
    handoff: NodeResult,
    /**
     * The workflow's script folder: `<workflowDir>/scripts/` (path-model
     * REQ-9). Script files (`def.file`) load from here.
     */
    scriptsDir: string,
    info: DispatchInfo,
  ): Promise<NodeResult>;
}

// --- Node execution state machine ---
//
// One shape, used recursively: a leaf dispatching a runner, a composite whose
// current descendant leaf is running, and the whole run itself (the root
// composite's execution) are all "a node executing". Same four phases at
// every depth. A crash at any depth propagates straight to the top — nothing
// in between can catch or reroute it, because composites don't own transitions.
export type NodeStatus =
  | { phase: "pending" }
  | {
      phase: "running";
      attempt: number;
      startedAt: number;
      lastHeartbeat: number;
      agentSessionId?: string;
      /** The runner name an agent state selected. Absent for the default
       *  runner and for script dispatches. */
      runner?: string;
      /** The resolved agent runner's `kind`. Absent when it declares none. */
      runnerKind?: AgentRunnerKind;
      /** Latest step count from the agent's own event stream, when the
       *  runner reports progress (`AgentRunner.run`'s optional
       *  `onProgress`) — see docs/specs/_built/agent-liveness/spec.md. Absent for
       *  script dispatches or runners that don't report progress. */
      agentStepCount?: number;
      /** Milliseconds since the last agent-reported progress event, as of
       *  this heartbeat's own timestamp (not live at read time — `status`/
       *  `monitor` add elapsed-since-heartbeat themselves, the same way
       *  they already do for `lastHeartbeat`). Absent under the same
       *  conditions as `agentStepCount`. */
      agentIdleMs?: number;
      /** Set only while the engine is nudging this attempt (1..3) — see
       *  docs/specs/_built/session-nudge/spec.md. Absent on an ordinary dispatch. */
      nudgeAttempt?: number;
      /** The nudgeable `CrashReason` kind that triggered this nudge. */
      nudgeReason?: CrashReason["kind"];
      /** Present only while the engine is waiting out a provider usage-limit
       *  backoff for this attempt — see docs/specs/_built/usage-limit-backoff/spec.md. */
      limitBackoff?: { probe: number; nextAttemptAt: number; waitedMs: number; detail?: string };
    }
  | { phase: "succeeded"; result: NodeResult }
  | { phase: "failed"; result: NodeResult }
  | { phase: "crashed"; reason: CrashReason; attempt: number };

export type CrashReason =
  | { kind: "runner-error"; error: string }
  | { kind: "usage-limit"; detail: string }
  | { kind: "timeout"; elapsedMs: number }
  | { kind: "handoff-missing" }
  | { kind: "handoff-unparseable"; parseError: string }
  | { kind: "malformed-result" }
  | { kind: "validation-failed"; message: string }
  | { kind: "no-transition"; state: string; event?: string }
  | { kind: "unresolved-target"; from: string; target: string }
  | { kind: "duplicate-id"; id: string }
  | { kind: "max-steps"; steps: number; state: string }
  | { kind: "cycle-limit"; composite: string; cycles: number }
  | { kind: "invalid-workflow"; errors: WorkflowValidationError[] };

const AGENT_FAILURE = Symbol.for("darkf.AgentFailure");

/**
 * Thrown by an `AgentRunner` in place of a plain `Error` when the harness
 * session may still be resumable despite the failure. Carries what a plain
 * `Error` can't: the session id to resume, and which `CrashReason` kind this
 * is — so the engine can route the correct nudge template without
 * inspecting the error message string. See
 * docs/specs/_built/session-nudge/spec.md.
 */
export class AgentFailure extends Error {
  agentSessionId?: string;
  crashReason?: CrashReason;
  /** Brand that every copy of this class shares. `instanceof` fails across
   *  module copies (a workflow that resolves its own install of the package),
   *  so the engine tests the brand through `isAgentFailure`. */
  readonly [AGENT_FAILURE]: true = true;
  constructor(message: string, opts?: { agentSessionId?: string; crashReason?: CrashReason }) {
    super(message);
    this.agentSessionId = opts?.agentSessionId;
    this.crashReason = opts?.crashReason;
  }
}

/**
 * True for an `AgentFailure` from any module copy of this package: an error
 * that carries the shared brand, or (for a runner of an earlier release, which
 * has no brand) an `Error` whose constructor is named `AgentFailure`. Use this
 * instead of `instanceof AgentFailure` (docs/specs/_built/runner-failure-identity).
 */
export function isAgentFailure(err: unknown): err is AgentFailure {
  if (!(err instanceof Error)) return false;
  return (
    (err as unknown as Record<symbol, unknown>)[AGENT_FAILURE] === true ||
    err.constructor.name === "AgentFailure"
  );
}

export interface StepTrace {
  state: string;
  scopePath: string[];
  result: NodeResult;
  timestamp: number;
}

// The full recording of a run is the journal: `onEvent` hands the typed
// `JournalRecord` of every journal line to the caller, live, as the engine
// writes it (REQ-1). `trace` below is just the succeeded-leaf summary the
// engine uses for routing and debugging.

export interface RunResult {
  runId: string;
  trace: StepTrace[];
  node: NodeStatus;
}

// --- Task lists ---
//
// One shared vocabulary for plan/dispatch task lists (docs/specs/_built/task-list-json/spec.md):
// workflows write it, `parseTaskList` narrows it, the OpenCode plugin renders it.
// Lowercase MoSCoW and `satisfies` are the locked names — the validator has no
// tolerance for the legacy shapes (`moscow`, task-side `requirements`).

export type TaskStatus = "pending" | "in-progress" | "done" | "failed";
export type TaskPriority = "must" | "should" | "could" | "won't";

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  /** Requirement ids this task satisfies, when the list carries requirements. */
  satisfies?: string[];
  /** Repo-root-relative paths this task may create or change — the task's
   *  declared scope, fallout files included. */
  files?: string[];
  priority?: TaskPriority;
}

export interface TaskRequirement {
  id: string; // "REQ-1", "NFR-2", "NG-1"
  kind: "req" | "nfr" | "ng";
  text: string;
  priority?: TaskPriority;
}

export interface TaskList {
  id: string;
  /** Paths to the spec documents the tasks implement, when present. */
  spec?: { prd?: string; design?: string };
  requirements?: TaskRequirement[];
  tasks: Task[];
}
