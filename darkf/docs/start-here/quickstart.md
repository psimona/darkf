---
title: Quickstart
description: Run a real agent that writes a haiku and commits it, end to end.
---

darkf ships a working example — `haiku-commit` — that uses a real agent
(Claude Code), not a stub. One cheap LLM call, so you see what an actual
run looks like instead of a canned demo. It's two states: an agent writes
a haiku into `README.md`, and a script checks it actually landed there
before committing.

## How a node works

Every node — agent or script — produces a **handoff**: a small JSON object
carrying the node's output and, optionally, an event naming what happened.

An agent gets a prompt describing the job and that schema; if its reply
doesn't comply, the engine retries before giving up.

A script is plain code — it must already return a compliant handoff,
since there's no prompt to retry against. Once the handoff validates, the
engine routes on its event to the next node, or exits if no node matches
or retries run out.

```mermaid
flowchart LR
    start-->|"dispatch"| node

    subgraph node["WorkflowNode"]
        direction LR
        agent
        script

        agent --> handoff
        script --> handoff

        handoff

        handoff --> validate
        validate -->|"validation fails for agent execution"| agent
    end

    exit
    validate -->|"no node exists"| exit
    validate -->|"agent retries exhausted"| exit

    next
    validate -->|"next node from on map"| next
```

## The example

```ts
// workflow.ts
import { EXIT, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
import { claudeCodeRunner } from "@psimona/darkf/src/kit/agents/claude-code.ts";
import { writeOutput } from "./output-types.ts";

export const agentRunner = claudeCodeRunner;

export const workflow: WorkflowDef = {
  initial: "Write",
  agent: { model: "claude-haiku-5-5" },
  states: {
    Write: {
      type: "agent",
      outputType: writeOutput,
      prompt:
        "Add a haiku about darkf to README.md, wrapped in HTML comments " +
        "<!-- haiku:start --> and <!-- haiku:end --> on their own lines, " +
        "so an automated check can find it.",
      // Unconditional: Check decides what actually happened by reading the
      // file, not by trusting whatever event the agent reports.
      next: "Check",
    },
    Check: {
      type: "script",
      file: "check.ts",
      on: { committed: EXIT, missing: "Write" },
    },
  },
};
```

Every agent leaf must declare an `outputType` — the schema of its
handoff output. `darkf validate` rejects the workflow without one
(`missing-output-type`), and a run crashes `invalid-workflow` before the
first dispatch. The declaration lives in its own file, built from a Zod
schema with `zodOutputType()`:

```ts
// output-types.ts
import { zodOutputType } from "@psimona/darkf/src/kit/validation/zod.ts";
import { z } from "zod";

// Check judges the README by reading the file from disk, not the handoff
// output. The declaration stays permissive — the rule guarantees a
// declaration, not a good one.
export const writeOutput = zodOutputType(z.unknown());
```

`check.ts` is plain code — no LLM involved in deciding whether the job is
actually done:

```ts
// scripts/check.ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DispatchInfo, NodeResult } from "@psimona/darkf/src/core/index.ts";

const START_MARKER = "<!-- haiku:start -->";
const END_MARKER = "<!-- haiku:end -->";

export default async function check(_handoff: NodeResult, info: DispatchInfo): Promise<NodeResult> {
  const readmePath = join(info.rootDir, "README.md");
  const text = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
  if (!text.includes(START_MARKER) || !text.includes(END_MARKER)) {
    return { event: "missing" };
  }

  const add = Bun.spawn(["git", "add", "README.md"], { cwd: info.rootDir });
  if ((await add.exited) !== 0) throw new Error("git add README.md failed");

  const commit = Bun.spawn(["git", "commit", "-m", "Add haiku to README"], {
    cwd: info.rootDir,
  });
  if ((await commit.exited) !== 0) throw new Error("git commit failed");

  return { event: "committed" };
}
```

Render it to see the shape before running anything:

```sh
bunx darkf render darkf/examples/haiku-commit
```

```
stateDiagram-v2
[*] --> Write
Write : 🤖 Write
Write --> Check
Check : ▸ Check
Check --> [*] : committed
Check --> Write : missing
classDef darkfAgent fill:#6d8dfa
classDef darkfScript fill:#3fae6a
class Write darkfAgent
class Check darkfScript
```

Rendered, that's:

```mermaid
stateDiagram-v2
[*] --> Write
Write : 🤖 Write
Write --> Check
Check : ▸ Check
Check --> [*] : committed
Check --> Write : missing
classDef darkfAgent fill:#6d8dfa
classDef darkfScript fill:#3fae6a
class Write darkfAgent
class Check darkfScript
```

## Run it

This makes one real `claude` call — real cost, typically around $0.10–$0.15
for a single haiku, not free. Needs the `claude` CLI installed and
authenticated. Run it from a scratch git repo with a `README.md`, not from
inside the darkf checkout itself (the agent's working directory follows
wherever you invoke `darkf` from):

```sh
mkdir my-project && cd my-project
git init
echo "# my-project" > README.md
git add README.md && git commit -m "initial"
bunx darkf run darkf/examples/haiku-commit
```

```
Write -> event=done
Check -> event=committed

status: succeeded
output: undefined
journal: .darkf/run/<runId>/record/journal.jsonl
```

`README.md` now has a haiku, committed:

```
<!-- haiku:start -->
Hidden branch of code,
dark-f weaves through silent logs—
truth waits in the shade.
<!-- haiku:end -->
```

## The journal

Every run writes its journal to
`.darkf/run/<runId>/record/journal.jsonl` — one line per record, JSON
per line, and every line a typed record: a `type` from the closed
`RecordType` registry, a `tick` (time, node path, step, attempt), and a
flat `body`. This run's, trimmed:

```
{"type":"workflow-start","tick":{"at":...,"path":[],"step":0,"attempt":0},"body":{"formatVersion":1,"runId":"...","pid":412,"source":{"commit":"...","dirty":false},"shape":{"start":"Write","nodes":[...]}}}
{"type":"node-started","tick":{"at":...,"path":["Write"],"step":1,"attempt":1},"body":{"runnerKind":"claude-code","model":"claude-haiku-5-5"}}
{"type":"node-succeeded","tick":{"at":...,"path":["Write"],"step":1,"attempt":1},"body":{"event":"done","agentSessionId":"..."}}
{"type":"agent-usage","tick":{"at":...,"path":["Write"],"step":1,"attempt":1},"body":{"inputTokens":222581,"outputTokens":1072,"cachedInputTokens":201997,"costUsd":0.13}}
{"type":"handoff","tick":{"at":...,"path":["Write"],"step":1,"attempt":1},"body":{"file":{"path":"record/handoff/00001-Write.1.json","sha256":"...","bytes":112,"mediaType":"application/json"}}}
{"type":"node-started","tick":{"at":...,"path":["Check"],"step":2,"attempt":1}}
{"type":"node-succeeded","tick":{"at":...,"path":["Check"],"step":2,"attempt":1},"body":{"event":"committed"}}
{"type":"handoff","tick":{"at":...,"path":["Check"],"step":2,"attempt":1},"body":{"file":{"path":"record/handoff/00002-Check.1.json","sha256":"...","bytes":24,"mediaType":"application/json"}}}
{"type":"run-end","tick":{"at":...,"path":[],"step":0,"attempt":0},"body":{"outcome":"succeeded"}}
```

Line 1 is the `workflow-start` record: the run's identity and the
workflow's shape, so the diagram comes from the journal alone — no
`workflow.ts` needed. `Write`'s `node-started` line carries the model
the dispatch runs on — the workflow default, since `Write` pins none;
the script dispatch's `node-started` line carries no `model`. Notice
`Write`'s terminal record says
`"event":"done"` — not `"committed"`. That's the agent's self-report,
and the workflow ignores it (`next`, not `on`); only `Check`'s
mechanical read of the file decides what happens next. The node's
output isn't in the journal — it sits in the handoff file the `handoff`
record names. The last line, `run-end`, answers "did it finish, and
how." See [Journal](../../concepts/journal/) for the whole registry.

Inspect a finished run directly:

```sh
bunx darkf report --run <runId>
```

```
run: <runId>
message: (none)
span: 19.8s, 2 dispatches

dispatches:
  Write            19.8s  -> done  kind=claude-code
  Check             0.0s  -> committed
usage (1 agent attempt): $0.13, 222581 in (201997 cached), 1072 out

diagram:
stateDiagram-v2
[*] --> Write
Write : 🤖 Write
Write --> Check
Check : ▸ Check
Check --> [*] : committed
Check --> Write : missing
classDef darkfAgent fill:#6d8dfa
classDef darkfScript fill:#3fae6a
class Write darkfAgent
class Check darkfScript
```

That's the real cost of the run above: one agent attempt, $0.13, mostly
cached reads. The usage sums the run's `agent-usage` records, and the
report ends with the workflow's diagram, drawn from the run's journal —
see [Journal](../../concepts/journal/). See
[CLI commands](../../reference/cli-commands/) for every
flag, and [Test your workflow](../../guides/test-your-workflow/) for how to
exercise this same routing logic without spending anything.

## See it in an editor

darkf also ships an experimental OpenCode plugin — a panel inside the
editor, instead of a second terminal for `darkf monitor`. Chat stays
visible beside it. A `panel │ full` toggle flips the panel full-screen,
and a narrow terminal always gets full-screen. Two tabs: `workflows`
catalogs every workflow definition as an expandable state graph, and
`runs` shows your runs. Active runs tile side by side, as many as the
width fits, and each drops out of the grid the moment it finishes. With
none active, `runs` falls back to a plain list — active runs first, each
with a spinner, with a search box. Selecting a run shows its live graph,
task tree, and dwell warnings. `Tab` cycles focus across the tab strip,
the content, and each tile.

If you run OpenCode inside a herdr pane, the plugin also reports the run
status to herdr. The herdr sidebar then shows the same line as the band
in the panel, with a state beside it: `working` while a run is live,
`blocked` on a stall, a crash, or a
workflow error, and `idle` with `darkf: finished` after a clean end. A
failed exit reports `blocked` too. With two or more live runs, the line
counts them (`2 darkf runs active`) and the state is `blocked` when any
of them has a stall, a crash, or an error. Closing OpenCode reports
`idle`, so the pane no longer shows `working` for a dead session. This
needs no setup: the plugin finds herdr through its environment, sends
nothing outside herdr, and a failed report never touches the panel.

<div style="border: 2px dashed var(--sl-color-gray-4); border-radius: 0.5rem; padding: 3rem 1.5rem; text-align: center; color: var(--sl-color-gray-3); margin: 1.5rem 0;">
  Screenshot coming soon — OpenCode plugin overlay
</div>

It's part of this repo (`darkf-opencode-plugin`), not yet published or
documented as its own install step.

Next, read [Node types](../../concepts/node-types/), then write your own in
[Write your first workflow](../../guides/write-your-first-workflow/).
