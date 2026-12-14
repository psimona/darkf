---
title: Pick an agent runner
description: The two built-in AgentRunner adapters, and the contract they implement.
---

Any `agent` state needs a workflow-supplied `AgentRunner` and a model:

```ts
export interface AgentRunner {
  kind?: string;
  run(id: string, def: AgentStateDef, handoff: NodeResult, info: DispatchInfo): Promise<NodeResult>;
}
```

darkf ships two concrete adapters in `@psimona/darkf/src/kit/agents/`.
Both read the model from the state's effective `agent` bag and reject a
dispatch without one. There is no fallback to the CLI's own default model.
A model id belongs to its harness: `claude-sonnet-5-5` is a Claude Code id,
`zai-coding-plan/glm-5.3-flash` an opencode id. `darkf validate` warns about
an id its runner does not recognize (see [Model warnings](#model-warnings)).
A run does not check it.

### `claudeCodeRunner`

Shells out to the `claude` CLI. Builds a prompt from the state's `prompt`,
the handoff, and the set of valid events, writes a handoff-file contract
the agent is instructed to fill in, and reads that file back as the
`NodeResult`. Reuses the CLI's own `session_id` across retries via
`agentSessionId` so a repair turn resumes context instead of starting cold.

```ts
import { DONE, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
import { claudeCodeRunner } from "@psimona/darkf/src/kit/agents/claude-code.ts";
import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

const greetOutput = zodOutputType(z.object({ greeting: z.string() }));

export const agentRunner = claudeCodeRunner;

export const workflow: WorkflowDef = {
  initial: "Greet",
  agent: { model: "claude-sonnet-5-5" },
  states: {
    Greet: { type: "agent", outputType: greetOutput, prompt: "Write a one-sentence greeting.", next: DONE },
  },
};
```

### `opencodeRunner`

Shells out to the `opencode` CLI (`opencode run -m <provider/model>
--format json`) — useful for pointing a workflow at any model OpenCode
supports, including a self-hosted one. Same handoff-file contract as
`claudeCodeRunner`. Parses OpenCode's NDJSON output stream and surfaces a
turn's finish reason (`stop`, `tool-calls`, `length`) directly in a crash,
rather than letting a silently-incomplete turn look like a clean exit with
a missing handoff file.

```ts
import { DONE, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
import { opencodeRunner } from "@psimona/darkf/src/kit/agents/opencode.ts";
import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

const greetOutput = zodOutputType(z.object({ greeting: z.string() }));

export const agentRunner = opencodeRunner;

export const workflow: WorkflowDef = {
  initial: "Greet",
  agent: { model: "zai-coding-plan/glm-5.3-flash" },
  states: {
    Greet: { type: "agent", outputType: greetOutput, prompt: "Write a one-sentence greeting.", next: DONE },
  },
};
```

## Per-state selection

The `agentRunner` export is the default harness. To run some states on
another one, register it by name in an `agentRunners` export and set
`runner` on those states:

```ts
import { DONE, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
import { claudeCodeRunner } from "@psimona/darkf/src/kit/agents/claude-code.ts";
import { opencodeRunner } from "@psimona/darkf/src/kit/agents/opencode.ts";
import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

export const agentRunner = opencodeRunner;                // default
export const agentRunners = { claude: claudeCodeRunner }; // selectable by name

// One outputType per agent state — shapes elided, this guide is about runners.
const planOutput = zodOutputType(z.unknown());
const buildOutput = zodOutputType(z.unknown());
const reviewOutput = zodOutputType(z.unknown());

export const workflow: WorkflowDef = {
  initial: "plan",
  agent: { model: "zai-coding-plan/glm-5.3-flash", auto: true }, // default
  states: {
    plan: {
      type: "agent",
      runner: "claude",
      agent: { model: "claude-sonnet-5-5" },
      outputType: planOutput,
      prompt: "Plan the change.",
      next: "build",
    },
    build: {
      type: "agent", // inherits the default runner, model and auto
      outputType: buildOutput,
      prompt: "Implement the plan.",
      next: "review",
    },
    review: {
      type: "agent",
      agent: { model: "zai-coding-plan/glm-5.3" }, // new model, keeps auto
      outputType: reviewOutput,
      prompt: "Review the change.",
      next: DONE,
    },
  },
};
```

The name is your own key in `agentRunners`, not the runner's `kind`, so you
can register two configurations of one harness. Only leaf states take
`runner`; composites pass nothing down.

### Which bag a state receives

- No `runner`: `{ ...workflow.agent, ...state.agent }`. The merge is
  shallow, so each state key replaces the default key.
- `runner` set: the state's own `agent` bag only, even when the named runner
  is the same object as the default. `model`, `auto` and `permissionMode`
  never carry over to another harness, so such a state pins its own `model`.

Permission settings differ between the built-in runners.
`claudeCodeRunner` defaults to `permissionMode: "bypassPermissions"`, while
`opencodeRunner` approves asks only with `auto: true`. Moving a state to
another runner can change what its agent may do.

### What fails before any dispatch

`darkf validate` and run start both reject:

| Error | Cause |
|---|---|
| `unknown-runner` | A state names a runner that is not an own key of `agentRunners`. It never falls back to the default. |
| `missing-runner` | A state names no runner and the workflow has no `agentRunner`. A workflow whose agent states all name one needs no default. |
| `missing-model` | A state's effective bag has no non-empty string `model`. This applies to custom runners too. |
| `missing-output-type` | An agent state has no `outputType`, or its value has no `safeParse` method. Scripts don't need one. |

`darkf validate` also fails on an `agentRunner` or `agentRunners` entry with
no `run` function. If you call `run()` yourself, pass both as
`RunOptions.agentRunner` and `RunOptions.agentRunners`.

### Model warnings

`darkf validate` prints a `warn agent models` line for each state whose model
its runner does not recognize. The exit code is unchanged.

| Runner | Warns when |
|---|---|
| `opencodeRunner` | `opencode models` does not list the id (a `#variant` suffix is ignored), or the list cannot be read. |
| `claudeCodeRunner` | The id is neither a Claude Code alias nor starts with `claude-`. A misspelled `claude-` id passes. |

A custom runner opts in with the optional
`checkModels(models, rootDir)` method, returning `{ model, message }` for each
id it does not recognize. It must not call a model.

### What a run records

Each agent dispatch opens a `node-started` record in the journal whose
body carries `runner` (the selected name, absent for the default),
`runnerKind` (the resolved runner's `kind`, absent when it declares
none), and `model` (the effective model: the state's own pin, else the
workflow default). `darkf report` prints the runner fields, not the
model. Session ids stay inside one node visit, and a state keeps its
runner for the whole visit, so one harness never receives another's
session id.

### Writing your own

Both adapters follow the same two moves: build a prompt that includes the
handoff and the valid events, then read back a result the harness wrote
somewhere durable. A third harness (pi, codex, or anything else with a
headless CLI or API) implements the same `AgentRunner` interface — nothing
in core or engine is specific to either shipped adapter.

For demos and tests, skip a real harness entirely — a plain object
satisfying `AgentRunner` is enough, as the `haiku-readme` example's stub
runner shows (see [Quickstart](../../start-here/quickstart/)). Its states still
need a `model` value, such as `agent: { model: "stub" }`, and an
`outputType` on every agent state — validateWorkflow doesn't care that
the runner is a stub.
