---
title: Package map
description: What each package and source folder is responsible for.
---

darkf ships two packages:

- **`@psimona/darkf`** — everything a workflow author or the `darkf` binary
  needs (npm publishes the unscoped `darkf` name as blocked).
  One package, four source folders under `src/`, laid out as one strict
  dependency chain:
  - **`core/`** — the shared vocabulary: `types.ts` (every type on this
    site's [Core types](../core-types/) page), `graph.ts`
    (registry-building and target resolution), `records.ts` (the journal
    record registry and its body types), `journal.ts` (the journal
    reader), `shape.ts` (the workflow's shape and its mapper),
    `run-fold.ts` (folds a journal into the run's state) and
    `run-paths.ts` (the one source of every run path). One
    runtime dependency, Zod — `types.ts` uses it for the fixed
    `NodeResult` envelope check; no public type references a schema
    library.
  - **`engine/`** — the interpreter. `run.ts` is the dispatch loop:
    retries, per-attempt timeouts, the `outputType` shape check and
    `validate` hook, usage-limit backoff, cycle-limit and
    `maxSteps` circuit breakers, unconditional journaling — every
    journal line is written here, once. Depends only
    on `core/`.
  - **`kit/`** — the workflow-authoring library: the two built-in
    `AgentRunner` adapters (`claudeCodeRunner`, `opencodeRunner`), the
    handoff contract, the node functions a node calls (`log`,
    `checkInArtifact` in `nodes.ts`), the shape renderer
    (`renderShape` in `render.ts`), the Zod adapter for `outputType`
    shape checks (`validation/zod.ts`), and the run registry/status
    helpers behind [CLI commands](../cli-commands/). Depends on `core/`
    and `engine/`.
  - **`cli/`** — the `darkf` binary itself. Depends on all three.
- **`darkf-opencode-plugin`** — an experimental OpenCode TUI integration
  (a non-modal panel inside the OpenCode editor: workflow definitions and
  run status, with active runs tiled side by side, plus a reporter that
  sends the run status to the herdr sidebar when OpenCode runs in a
  herdr pane). No public release yet. Its own package,
  because its peer dependencies (`@opencode/plugin`, `@opentui/*`,
  `solid-js`) are real and optional — no other consumer needs them.

A dependency-cruiser rule enforces the one-way chain
`core → engine → kit → cli` in CI; `core/` can never import any of its
own consumers, and `engine/` can never import the harness.
