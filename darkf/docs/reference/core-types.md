---
title: Core types
description: The shared vocabulary every darkf folder builds on — @psimona/darkf/src/core/types.ts.
---

These types are `core`'s public vocabulary. Everything else in
the package is built on top of them.

```ts
export interface NodeResult {
  event?: string;
  output?: unknown;
  agentSessionId?: string; // opaque harness session id; relayed on a retry of the same node
  usage?: AgentUsageBody; // one agent attempt's tokens/cost (REQ-16) — the engine journals it for the accepted attempt, at node exit before routing
}

export const DONE = "[*]" as const; // the workflow completed
export const FAILED = "[-]" as const; // the graph gave up
export { DONE as EXIT }; // deprecated alias; prefer DONE

export type Target = string;

export interface AgentStateDef {
  type: "agent";
  prompt: string;
  agent?: Record<string, unknown>;
  runner?: string; // key into the workflow's `agentRunners`; absent: the default `agentRunner`
  outputType?: OutputSchema; // checks result.output, before `validate` runs; required by validateWorkflow — an agent leaf without a usable one is rejected (missing-output-type)
  title?: string; // display title for the journal's workflow shape; default: the state's id
  on?: Record<string, string>;
  next?: string;
  retries?: number;
  timeoutMs?: number;
  usageLimitRetryMs?: number;
  usageLimitMaxWaitMs?: number;
  validate?: (result: NodeResult, handoff: NodeResult) => string | undefined;
}

export interface OutputSchema {
  safeParse(value: unknown): { success: true } | { success: false; message: string };
}

export interface ScriptStateDef {
  type: "script";
  file: string;
  title?: string; // display title for the journal's workflow shape; default: the state's id
  on?: Record<string, string>;
  next?: string;
  retries?: number;
  timeoutMs?: number;
  usageLimitRetryMs?: number;
  usageLimitMaxWaitMs?: number;
  validate?: (result: NodeResult, handoff: NodeResult) => string | undefined;
}

export interface CompositeStateDef {
  title?: string; // display title for the journal's workflow shape; default: the state's id
  initial: string;
  states: Record<string, StateDef>;
  maxCycles?: number;
}

export type StateDef = AgentStateDef | ScriptStateDef | CompositeStateDef;

export interface WorkflowDef {
  initial: string;
  states: Record<string, StateDef>;
  agent?: Record<string, unknown>; // default `agent` bag for states on the default runner
}

export interface DispatchInfo {
  runId: string;
  validEvents: string[];
  hasFallback: boolean;
  attempt: number;
  agentSessionId?: string;
  previousFailure?: CrashReason;
  step: number;
  cwd: string; // working directory for agents and scripts (the invocation directory)
  runDir: string; // the run's own folder <darkfRoot>/.darkf/run/<runId>/, even when cwd is a linked worktree
  dirs: DispatchDirs; // the run's handoff, artifacts and scratch folders
}

export interface DispatchDirs {
  handoff: string; // this visit's handoff folder (REQ-15)
  artifacts: string; // the check-in folder (REQ-7)
  scratch: string; // the workflow's working files — the engine never reads it
}

export type AgentRunnerKind = "claude-code" | "opencode" | (string & {});

export interface AgentProgress {
  at: number; // when this snapshot was taken
  stepCount: number; // cumulative step-level events seen so far this attempt
  lastEvent: string; // most recent event's raw type string, display-only
}

export interface ModelWarning {
  model: string;
  message: string;
}

export interface AgentRunner {
  kind?: AgentRunnerKind;
  checkModels?(models: string[], cwd: string): Promise<ModelWarning[]>; // `darkf validate` only
  run(
    id: string,
    def: AgentStateDef,
    handoff: NodeResult,
    info: DispatchInfo,
    onProgress?: (progress: AgentProgress) => void,
  ): Promise<NodeResult>;
}

export interface ScriptRunner {
  run(id: string, def: ScriptStateDef, handoff: NodeResult, scriptsDir: string, info: DispatchInfo): Promise<NodeResult>;
}

export type NodeStatus =
  | { phase: "pending" }
  | { phase: "running"; attempt: number; startedAt: number; lastHeartbeat: number; agentSessionId?: string;
      runner?: string; runnerKind?: AgentRunnerKind;
      agentStepCount?: number; agentIdleMs?: number;
      nudgeAttempt?: number; nudgeReason?: CrashReason["kind"];
      limitBackoff?: { probe: number; nextAttemptAt: number; waitedMs: number; detail?: string } }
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

// from graph.ts — the problems `validateWorkflow` collects, one per state
export type WorkflowValidationError =
  | { kind: "unresolved-target"; from: string | null; target: string }
  | { kind: "initial-cycle"; cycle: string[] }
  | { kind: "dead-end-leaf"; state: string }
  | { kind: "unknown-runner"; state: string; runner: string; known: string[] }
  | { kind: "missing-runner"; state: string }
  | { kind: "missing-model"; state: string }
  | { kind: "missing-output-type"; state: string };

export interface StepTrace {
  state: string;
  scopePath: string[];
  result: NodeResult;
  timestamp: number;
}

export interface RunResult {
  runId: string;
  trace: StepTrace[];
  node: NodeStatus;
}

// Task lists (docs/specs/_built/task-list-json/spec.md)
export type TaskStatus = "pending" | "in-progress" | "done" | "failed";
export type TaskPriority = "must" | "should" | "could" | "won't";

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  satisfies?: string[];
  files?: string[];
  priority?: TaskPriority;
}

export interface TaskRequirement {
  id: string;
  kind: "req" | "nfr" | "ng";
  text: string;
  priority?: TaskPriority;
}

export interface TaskList {
  id: string;
  spec?: { prd?: string; design?: string };
  requirements?: TaskRequirement[];
  tasks: Task[];
}
```

On a `running` agent dispatch, `runner` is the name the state selected
(absent for the default runner) and `runnerKind` is the resolved runner's
`kind` (absent when it declares none). Script dispatches carry neither.

`DONE` routes a workflow to success; `FAILED` routes it to a failed
terminal. Both are routing sentinels, not state ids. `EXIT` is a
deprecated alias for `DONE`.

An `invalid-workflow` crash means `validateWorkflow` rejected the
workflow before the first dispatch — see [Failure
modes](../../concepts/failure-modes/) for when that happens.

The runner objects are not part of a `WorkflowDef`. A workflow module
exports them, and `run()` takes them as `RunOptions.agentRunner` (the
default) and `RunOptions.agentRunners?: Record<string, AgentRunner>` (the
ones a state selects by name). `RunOptions` belongs to `engine`.

`RunOptions.onEvent` carries the typed journal record of every line
(docs/specs/_built/journal, REQ-1). The journal's own line shape is described
in [Journal](../../concepts/journal/). `StepTrace` is narrower: one
entry per succeeded leaf dispatch, used for routing and debugging
rather than the full transition history.

See [Node types](../../concepts/node-types/) and [Failure
modes](../../concepts/failure-modes/) for what these mean in use, not just
their shape.
