---
title: Write your first workflow
description: The minimum shape darkf needs to run.
---

A workflow is a directory containing a `workflow.ts` that exports a
`WorkflowDef`, plus a `scripts/` directory holding anything your `script`
states reference.

```ts
// darkf/my-workflow/workflow.ts
import { EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";

export const workflow: WorkflowDef = {
  initial: "Greet",
  states: {
    Greet: {
      type: "script",
      file: "greet.ts",
      next: EXIT,
    },
  },
};
```

```ts
// darkf/my-workflow/scripts/greet.ts
import type { NodeResult } from "@psimona/darkf/src/core/index.ts";

export default function greet(handoff: NodeResult): NodeResult {
  return { output: { greeting: "hello" } };
}
```

`darkf/` (no dot) is where this lives in your project — commit it like any
other source. It's a different directory from `.darkf/` (dot-prefixed),
which darkf writes its own run artifacts into (journal, handoff files,
registry) and which you gitignore wholesale.

Render it before running anything — this catches unresolved targets and
duplicate ids without spending an agent call:

```sh
bunx darkf render my-workflow
```

Run it:

```sh
bunx darkf run my-workflow
```

A workflow module can also export `input` (the seed `NodeResult` for the
first dispatch), `agentRunner` (the default runner, required if any
`type: "agent"` state names no `runner`), `agentRunners` (runners a state
selects by name),
and `scriptRunner` (optional — only needed if a script needs run-aware
`DispatchInfo`, not just the plain handoff).

### Adding an agent state

An `agent` state needs a `prompt`, a model, an `outputType`, and a
configured `agentRunner`. Define the schema first — the `outputType`
declares the shape of the state's handoff output. Put it in its own
file, built with `zodOutputType()`, and import only the built value:

```ts
// output-types.ts
import { z } from "zod";
import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";

const GreetOutputSchema = z.object({ greeting: z.string() });
export const greetOutput = zodOutputType(GreetOutputSchema);
```

Then add the agent state, pointing `outputType` at the built value:

```ts
Greet: {
  type: "agent",
  agent: { model: "claude-haiku-5-5" }, // required: every agent state needs a model
  prompt: "Write a one-sentence greeting.",
  outputType: greetOutput, // required: validateWorkflow rejects an agent leaf without one
  on: { done: EXIT },
},
```

```ts
export const agentRunner: AgentRunner = claudeCodeRunner; // or opencodeRunner
```

See [Pick an agent runner](../pick-an-agent-runner/) for the two
built-in options and for choosing a runner per state.

### Branching and retrying

- `on: { eventName: "NextState" }` routes by the event a node's result
  carries; `next: "NextState"` is the unconditional shorthand for a node
  that always has exactly one way forward.
- `retries: 2` on a leaf bounds reattempts after a crash (default: 0, no
  retry).
- `timeoutMs` caps one dispatch attempt (default: 1 hour).
- `usageLimitRetryMs` / `usageLimitMaxWaitMs` tune how a leaf waits out
  a provider usage limit (defaults: re-probe every 30 minutes, give up
  after 24 hours). A wait consumes no retry attempt and no `timeoutMs`
  budget; see [Failure modes](../../concepts/failure-modes/).
- `outputType` checks the shape of an agent's `output` payload before
  `validate` runs — every agent leaf must declare one (`darkf validate`
  rejects the workflow otherwise); build one from a Zod schema with
  `zodOutputType()` (`@psimona/darkf/src/kit/validation/zod.ts`); see
  [Node types](../../concepts/node-types/).
- `validate(result, handoff)` runs a plain code check against a result
  before it's accepted as `succeeded`; returning a string rejects it as
  `validation-failed` — an agent leaf gets up to three corrective nudges
  in its live session before a fresh attempt spends a retry; see
  [Failure modes](../../concepts/failure-modes/).

There is no condition-expression or YAML config layer here on purpose — see
the repo's `PHILOSOPHY.md` for why. Anything more conditional than a plain
`on` map belongs in a script's own code.
