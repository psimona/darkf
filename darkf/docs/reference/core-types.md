---
title: Core types
description: The shared vocabulary every darkf folder builds on — @psimona/darkf/src/core/types.ts.
---

These types are `core`'s whole public surface. Everything else in
the repo is built on top of them.

```ts
export interface NodeResult {
  event?: string;
  output?: unknown;
  agentSessionId?: string;
}

export const EXIT = "[*]" as const;

export interface AgentStateDef {
  type: "agent";
  prompt: string;
  agent?: Record<string, unknown>;
  runner?: string; // key into the workflow's `agentRunners`; absent: the default `agentRunner`
  outputType?: OutputSchema; // checks result.output, before `validate` runs; required by validateWorkflow — an agent leaf without a usable one is rejected (missing-output-type)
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
  on?: Record<string, string>;
  next?: string;
  retries?: number;
  timeoutMs?: number;
  usageLimitRetryMs?: number;
  usageLimitMaxWaitMs?: number;
  validate?: (result: NodeResult, handoff: NodeResult) => string | undefined;
}

export interface CompositeStateDef {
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
  rootDir: string;
}

export type AgentRunnerKind = "claude-code" | "opencode" | (string & {});

export interface ModelWarning {
  model: string;
  message: string;
}

export interface AgentRunner {
  kind?: AgentRunnerKind;
  checkModels?(models: string[], rootDir: string): Promise<ModelWarning[]>; // `darkf validate` only
  run(id: string, def: AgentStateDef, handoff: NodeResult, info: DispatchInfo): Promise<NodeResult>;
}

export interface ScriptRunner {
  run(id: string, def: ScriptStateDef, handoff: NodeResult, baseDir: string, info: DispatchInfo): Promise<NodeResult>;
}

export type NodeStatus =
  | { phase: "pending" }
  | { phase: "running"; attempt: number; startedAt: number; lastHeartbeat: number; agentSessionId?: string;
      runner?: string; runnerKind?: AgentRunnerKind;
      limitBackoff?: { probe: number; nextAttemptAt: number; waitedMs: number } }
  | { phase: "succeeded"; result: NodeResult }
  | { phase: "crashed"; reason: CrashReason; attempt: number };

export type CrashReason =
  | { kind: "runner-error"; error: string }
  | { kind: "usage-limit"; detail: string }
  | { kind: "timeout"; elapsedMs: number }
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

export interface NodeEvent {
  runId: string;
  state: string;
  scopePath: string[];
  status: NodeStatus;
  timestamp: number;
}

export interface RunResult {
  runId: string;
  trace: StepTrace[];
  node: NodeStatus;
}
```

On a `running` agent dispatch, `runner` is the name the state selected
(absent for the default runner) and `runnerKind` is the resolved runner's
`kind` (absent when it declares none). Script dispatches carry neither.

An `invalid-workflow` crash means `validateWorkflow` rejected the
workflow before the first dispatch — see [Failure
modes](../../concepts/failure-modes/) for when that happens.

The runner objects are not part of a `WorkflowDef`. A workflow module
exports them, and `run()` takes them as `RunOptions.agentRunner` (the
default) and `RunOptions.agentRunners?: Record<string, AgentRunner>` (the
ones a state selects by name). `RunOptions` belongs to `engine`.

`NodeEvent` is the journal's own line shape — see [Journal](../../concepts/journal/).
`StepTrace` is narrower: one entry per succeeded leaf dispatch, used
for routing and debugging rather than the full transition history.

See [Node types](../../concepts/node-types/) and [Failure
modes](../../concepts/failure-modes/) for what these mean in use, not just
their shape.
