---
status: implemented
---

# Runner failure identity: recognize an `AgentFailure` from any module copy

## Problem

An agent runner reports a failed dispatch by throwing `AgentFailure`. The
error carries the session id to resume and the `CrashReason` kind. The engine
reads both fields so that it can nudge the session, wait for a usage limit,
and record the real reason in the journal (`session-nudge`,
`usage-limit-backoff`, `provider-hang`, `failure-metadata`).

The engine finds that error with `err instanceof AgentFailure`
(`engine/run.ts`, the dispatch `catch` block). That check holds only when the
runner and the engine share one copy of the module that defines the class. A
workflow outside the engine package does not: it imports its runner and its
sentinels from `@psimona/darkf/src/...`, and the engine runs from another
install.

### Reproduction (2026-12-04, darkf 0.9.0)

One workflow with one agent state. Its runner throws
`AgentFailure("boom", { agentSessionId: "sess-1", crashReason: { kind:
"handoff-missing" } })`. The engine starts through
`bun x @psimona/darkf@0.9.0 run <workflow folder>`.

| Class imported by the workflow from | Journal `reason` of the crash |
|---|---|
| its own resolution of `@psimona/darkf` (a second copy) | `runner-error`, error `boom` |
| the path of the engine's own copy | `handoff-missing` |

The engine runs from `~/.bun/install/cache/.bunx-1000/@psimona/darkf@0.9.0/…`.
The workflow import resolves to
`~/.bun/install/cache/@psimona/darkf@0.9.0@@@1/…`. Bun gives each file path its
own module instance, so each path has its own `AgentFailure`.

### Root cause

1. The thrown error is not an instance of the engine's class, so the check is
   false and the engine takes the generic branch.
2. The generic branch records `runner-error` with the message. It drops
   `agentSessionId` and `crashReason`.
3. The nudge test needs both fields, so the session is not nudged. A usage
   limit stops being a wait.
4. The class identity rests on module identity, and the engine cannot control
   module resolution of code that it loads from a workflow folder.
5. Nothing in the repository tests that case. A workflow inside the repository
   resolves the engine through a workspace link to one copy, and the engine
   tests import one copy.

What does not break: retries (the engine retries any thrown error), `DONE` and
`FAILED` (plain strings), and types (erased at run time).

### Blast radius

`instanceof AgentFailure` is the only check in `src/` that crosses the
workflow boundary on a class that the package exports. The other checks use
`Error` (built in), `TimeoutError` (private to the engine), and
`DuplicateStateIdError` (thrown and caught inside the engine copy).

## Requirements

- REQ-1 (Must): The engine shall recognize an agent failure that a runner
  throws, whichever module copy defined the class of that error.
- REQ-2 (Must): `AgentFailure` shall carry a brand that every copy of the
  class shares: the global symbol `Symbol.for("darkf.AgentFailure")`. The core
  entry shall export `isAgentFailure(err)`, which is true for an `Error` that
  carries the brand.
- REQ-3 (Must): `isAgentFailure` shall also be true for an `Error` whose
  constructor name is `AgentFailure`, so that an error from a runner of an
  earlier release (no brand) is still recognized.
- REQ-4 (Must): The engine shall use `isAgentFailure`, and shall not test
  `instanceof AgentFailure`.
- REQ-5 (Must): A test shall throw an `AgentFailure` whose class comes from a
  second module instance, and shall show that the journal records the same
  reason, session id, and nudge behavior as with one copy.
- REQ-6 (Must): A test shall fail when `src/engine/` tests an exported core
  class with `instanceof`. The test shall find the exported classes itself, so
  that a new class is caught. A class that the engine throws and catches inside
  its own copy (`DuplicateStateIdError`) may stay on an allowlist with its
  reason.
- REQ-7 (Must): The release notes shall state the first version with the fix.
  A workflow outside the package that needs nudges or usage-limit waits shall
  pin the engine at or above that version.

## Design

`AgentFailure` gets a read-only property keyed by the global symbol, set in
the constructor. `Symbol.for` returns the same symbol in every module instance
of one runtime, so the property survives a second copy of the class.

```ts
const AGENT_FAILURE = Symbol.for("darkf.AgentFailure");

export function isAgentFailure(err: unknown): err is AgentFailure {
  return err instanceof Error &&
    ((err as Record<symbol, unknown>)[AGENT_FAILURE] === true ||
      err.constructor.name === "AgentFailure");
}
```

The engine reads the fields only after the guard, so a false positive can
cost only an `undefined` field, which the engine already handles.

Version pairs:

| Engine | Workflow copy | Result |
|---|---|---|
| fixed | fixed | recognized by brand |
| fixed | earlier release | recognized by constructor name (REQ-3) |
| earlier release | any | not recognized: the engine needs the fix, so REQ-7 asks for the pin |

### Tests

- A fixture module that exports the class through a distinct specifier, such
  as a query string, to get a second instance in one process (REQ-5).
- The same dispatch with one copy and with two copies must give equal journal
  reasons and the same nudge count.
- A scan of `src/engine/*.ts` for `instanceof` on the exported classes
  (REQ-6).

## Non-goals

- NG-1: Removing duplicate copies. The engine cannot control how a workflow
  folder resolves its imports.
- NG-2: Changing the runner contract or the `AgentFailure` fields.
- NG-3: A brand for the other exported classes. No other check crosses the
  boundary today. The scan of REQ-6 catches a new one.

## Decisions, assumptions, open questions

- D-1: A brand, not module de-duplication. A start through `bun x`, a global
  install, and a project install legitimately resolve to different copies.
- D-2: The constructor-name fallback stays for one major line, so that
  workflows built against an earlier release keep their nudges.
- A-1: `Symbol.for` returns one symbol across module instances in one Bun
  process.
- OQ-1: Whether to export a brand check for runner authors outside the package
  (`isAgentFailure` is exported by REQ-2, so the answer is likely yes).

## Changelog

- 2026-12-04: Implemented. The scan of
  REQ-6 derives the exported classes and allowlists `DuplicateStateIdError`.
  Checked end to end: the engine of this branch with a workflow that resolves
  the unfixed 0.9.0 class records `handoff-missing` (before: `runner-error`).
- 2026-12-04: New spec. Found while moving the spec workflow out of the
  repository. Reproduced and root-caused.
