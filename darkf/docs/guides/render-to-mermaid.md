---
title: Render a workflow to mermaid
description: See a workflow's shape before — or while — it runs.
---

```sh
bunx darkf render my-workflow
```

prints a mermaid `stateDiagram-v2` block straight to stdout — paste it into
any mermaid-aware viewer (GitHub renders mermaid code blocks natively) to
see the graph. This reads only `workflow.ts`; it never runs anything, so
it's safe to use on a workflow that calls a real paid agent.

Every `darkf run` prints the journal path at the end — the diagram of the
run's workflow comes from the `workflow-start` record of that journal.

The mermaid definition is a render target, never a parsed input — darkf
never reads a `.mmd` file back as a workflow. The `WorkflowDef` object in
`workflow.ts` is the only source of truth; mermaid is strictly one-way,
generated from it.
