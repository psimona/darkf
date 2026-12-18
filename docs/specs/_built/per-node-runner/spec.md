# Per-node runner override: choose the harness and the model on each agent state

A workflow sets its harness once, in the `agentRunner` export. Its model is
set on each state, with no workflow default. This spec gives the workflow a
default for both, and lets each agent state override them.

## Problem

`AgentStateDef` carries a free-form `agent` bag
(`darkf/src/core/types.ts`). Both built-in runners read `agent.model` from it,
so two states of one workflow can run different models.

The harness is not per state. `RunOptions.agentRunner`
(`darkf/src/engine/run.ts`) is one `AgentRunner`, and the engine calls it for
every agent state. A state cannot name another one.

The two settings are not independent. A model id belongs to a harness:
`zai-coding-plan/glm-5.3-flash` is an opencode id, `claude-sonnet-5-5` is a
Claude Code id. So per-state model selection stops at the harness boundary.
Putting a Claude id on one state of an opencode workflow hands that id to
opencode.

Seen in a consumer workflow (2026-11-29): the
planner and plan reviewer were to run Claude Sonnet while every other state
stayed on opencode. The only way was a hand-written runner that dispatches on
the model name prefix. That has three costs:

- Every consumer that mixes harnesses writes the same dispatcher.
- The harness is inferred from the spelling of a model id, which the graph
  does not declare and `darkf validate` cannot check.
- The dispatcher has no truthful `kind`, so the run's recorded
  `agentRunnerKind` is absent, and nothing records which harness ran a state.

## Goals

- An agent state can name its harness. A state that names none uses the
  workflow default, as today.
- Model and harness are both set on the state, side by side.
- A workflow can set a default model, which a state overrides.
- A state that names an unknown harness fails before any dispatch, in
  `darkf validate` and at run start.
- The journal records which harness ran each agent dispatch.
- Every agent state resolves to a model. One that does not fails before any
  dispatch, in `darkf validate` and at run start.
- Existing workflows that pin a model on every agent state run unchanged.
  **Breaking:** all others must add one. The release is 0.8.0.

## Non-goals

- **Inheritance from composites.** Only leaf states take the override.
- **Defaults per named runner.** The workflow's default `agent` bag belongs to
  the default runner only.
- **Choosing harness or model from the command line or at run time.** The
  graph declares both.
- **Rejecting a model id that does not suit its runner.** The check is
  advisory (see Model warnings); darkf keeps no model list of its own.
- **Fallback between harnesses** when one is unavailable or out of quota. See
  `docs/specs/provider-hang` (slice 2).
- **New adapters.** The harness-adapters draft was removed unbuilt
  (2026-12-18); see CONTRIBUTING.md.
- **Other parity between the built-in runners** (see Related gaps).

## Design overview

### Authoring surface

```ts
import { claudeCodeRunner } from "@psimona/darkf/src/kit/agents/claude-code.ts";
import { opencodeRunner } from "@psimona/darkf/src/kit/agents/opencode.ts";

export const agentRunner = opencodeRunner;                // default
export const agentRunners = { claude: claudeCodeRunner }; // selectable by name

export const workflow: WorkflowDef = {
  initial: "plan",
  agent: { model: "zai-coding-plan/glm-5.3-flash", auto: true }, // default
  states: {
    plan: {
      type: "agent",
      runner: "claude",
      agent: { model: "claude-sonnet-5-5" },
      prompt: PLAN,
      next: "build",
    },
    build: {
      type: "agent", // inherits the default runner, model and auto
      prompt: BUILD,
      next: "review",
    },
    review: {
      type: "agent",
      agent: { model: "zai-coding-plan/glm-5.3" }, // new model, keeps auto
      prompt: REVIEW,
      next: DONE,
    },
  },
};
```

`runner` is a typed, optional string on `AgentStateDef`, not a key inside
`agent`: the engine selects by it, while `agent` stays the runner's own bag,
apart from the `model` presence check below. The name is the workflow's own key in `agentRunners`. It is not the runner's
`kind`, so one workflow can register two configurations of the same harness.

### Types

```ts
export interface AgentStateDef extends BaseLeafDef {
  type: "agent";
  prompt: string;
  agent?: Record<string, unknown>;
  /** Key into the workflow's `agentRunners`. Absent: the default `agentRunner`. */
  runner?: string;
}

export interface WorkflowDef {
  initial: string;
  states: Record<string, StateDef>;
  /** Default `agent` bag for states on the default runner. */
  agent?: Record<string, unknown>;
}

export interface RunOptions {
  agentRunner?: AgentRunner;
  agentRunners?: Record<string, AgentRunner>;
  // ...
}
```

`core` and `engine` gain no import from `kit`. The workflow supplies the
runner objects, as it does today.

### Resolution

For each agent dispatch:

1. `def.runner` set: use `agentRunners[def.runner]`.
2. Otherwise: use `agentRunner`.

A set `runner` never falls back to the default. A workflow whose agent states
all name a runner needs no `agentRunner`.

### Default `agent` bag

- A state with no `runner` receives `{ ...workflow.agent, ...def.agent }`. The
  merge is shallow: each state key replaces the default key.
- A state with `runner` set receives only its own `agent` bag. This holds even
  when the named runner is the same object as the default. A model id, `auto`
  or `permissionMode` therefore never carries over to another harness.
- The engine merges before dispatch and passes the runner a copy of the state
  definition. It does not modify the workflow. Runners keep reading
  `def.agent`.

### Validation

Three new `WorkflowValidationError` kinds:

```ts
| { kind: "unknown-runner"; state: string; runner: string; known: string[] }
| { kind: "missing-runner"; state: string }
| { kind: "missing-model"; state: string }
```

- `unknown-runner`: a state names a runner that is not an own key of
  `agentRunners` (`Object.hasOwn`, so `toString` is unknown).
- `missing-runner`: a state names no runner and the workflow has no default.
- `missing-model`: the state's effective `agent` bag (after the default merge)
  has no non-empty string `model`. This applies to every agent state, whatever
  its runner, custom runners included.

The signature is `validateWorkflow(registry, workflow, runners?)`. It reads
`initial` and the default `agent` bag from the `WorkflowDef`, so a caller cannot
leave the bag out. `runners` is `{ names: string[]; hasDefault: boolean }`, so
`core` stays free of runner objects. Without it, `validateWorkflow` skips both
runner checks. The model check always runs. `run()`
passes it and surfaces the errors through the existing `invalid-workflow`
crash, before any dispatch. A workflow with agent states and no default runner
therefore fails at run start, where today it fails at dispatch as a
`runner-error` that uses up retries.

`darkf validate` passes the module's keys and prints one line per error. It
requires `exports agentRunner` today. The check becomes: every agent state
resolves to a runner. It also fails when `agentRunner` or an `agentRunners`
entry is present and has no `run` function.

`claudeCodeRunner` also rejects a dispatch with no model, as `opencodeRunner`
does, so a direct caller of the runner gets the same rule.

`darkf run` and the detached worker pass the module's `agentRunners` to
`run()`.

### Model warnings

`AgentRunner` gains an optional method, which only `darkf validate` calls:

```ts
checkModels?(models: string[], rootDir: string): Promise<ModelWarning[]>;
// ModelWarning = { model: string; message: string }
```

`validate` calls it once per runner with the effective models of that runner's
states, and prints one `warn agent models` line per affected state. A thrown
error prints a warning that the model could not be checked. Warnings never
change the exit code. `run()` never calls the method.

- `opencodeRunner` warns about an id that `opencode models`, run in the
  invocation directory, does not list. It ignores a `#variant` suffix.
- `claudeCodeRunner` warns about an id that is neither a Claude Code alias nor
  starts with `claude-`. Claude Code lists no models, so a misspelled
  `claude-` id passes.
- A runner without the method is not checked.

### What each dispatch records

`DispatchInfo` is unchanged. The `running` node status gains two optional
fields:

- `runner`: the name the state selected. Absent for the default runner.
- `runnerKind`: the resolved runner's `kind`. Absent when it declares none.

The name tells apart two configurations of one harness, and identifies a custom
runner with no `kind`. `foldReport` copies both fields from the `running` event
onto `ReportDispatch`, and `darkf report` prints them.
`RegistryEntry.agentRunnerKind` keeps its meaning: the kind of the default
runner.

### Retries and sessions

A session id belongs to the harness that produced it. The engine already
scopes `agentSessionId` to one node visit, and a state resolves to the same
runner for the whole visit, so a session id never crosses harnesses. A test
pins this.

## Acceptance

1. A workflow with two agent states and two runners dispatches each state to
   the runner it resolves to, with that state's `agent` bag.
2. A workflow with a model on every agent state and no `runner` field behaves
   as before.
3. `runner: "typo"` fails `darkf validate` and `run()` before any dispatch,
   naming the state, the name and the known names.
4. A workflow without a default runner passes validation when every agent
   state names a registered one, and fails when one does not.
5. The `running` status of each agent dispatch carries the selected `runner`
   name and the resolved runner's `kind`.
6. After a state on one runner returns a session id, the next state on another
   runner receives none.
7. `darkf report` shows the runner name and kind of each agent dispatch.
8. `darkf validate` fails on an `agentRunners` entry with no `run` function,
   and `runner: "toString"` is reported as unknown.
9. A state with no `runner` receives the workflow's `agent` bag with its own
   keys on top. A state with `runner` receives only its own bag.
10. An agent state with no effective model fails `darkf validate` and `run()`
    before any dispatch, naming the state. A model from the default bag
    satisfies the check for default-runner states only.
11. `claudeCodeRunner` rejects a dispatch with no model without starting the
    CLI.
12. Every shipped workflow and example passes `darkf validate`.

13. `darkf validate` warns about an unrecognized model, and about a model list
    it cannot read, and exits as it would without the warning.

All thirteen use stub runners or a stand-in CLI; no LLM spend.

## Migration

- Pin a model in the shipped workflows that use `claudeCodeRunner` with none:
  `claude-haiku-5-5` for `article-classifier`, `haiku-commit` and
  `task-queue`; `claude-sonnet-5-5` for `series-ordering`.
- `haiku-readme` uses a custom runner that calls no model. It still needs a
  `model` value.
- Existing tests with unpinned agent states need a model.
- The release note names the breaking change and the fix.

## Docs

Every workflow sample in the docs and in `skills/darkf-writing-workflows` pins
a model.

`guides/pick-an-agent-runner.md` gains a section on per-state selection.
`reference/core-types.md` and `concepts/node-types.md` list the new fields,
including `WorkflowDef.agent`.

## Alternatives considered

- **Dispatch on the model id** (a built-in router runner). No schema change,
  but the harness stays implicit, unvalidated and unrecorded, and ids from
  different harnesses need not stay distinguishable.
- **A typed `model` field** on the workflow and the state. It catches a
  misspelled key, but gives a state two places to set its model and changes
  both runners.
- **Built-in names without registration** (`runner: "claude-code"` with no
  `agentRunners` export). `engine` may not import `kit`, so the CLI would have
  to supply them, and a direct `run()` caller would not get them. The explicit
  export also keeps every harness visible in the workflow.
- **An `AgentRunner` object on the state.** No name lookup, but the graph stops
  being plain data, which `render` and tooling read.
- **`agent.runner` inside the free-form bag.** No type change, but the engine
  would read a key from a bag documented as the runner's own, and a typo in the
  key goes unnoticed.

## Related gaps

Not fixed here; they matter more once a workflow can mix harnesses.

- `claudeCodeRunner` does not classify usage limits, so a quota wall crashes
  the dispatch where an opencode state would wait. This was left out of
  `_built/usage-limit-backoff` on purpose.
- `claudeCodeRunner` defaults to `bypassPermissions`; `opencodeRunner`
  approves asks only with `agent.auto`. One state's override changes its
  permission posture.
