# Mandatory `outputType` on agent leaves, enforced by `validateWorkflow`

Builds on `docs/specs/_built/output-validation/spec.md` (introduces `outputType`,
the `OutputSchema` interface, and nudge-on-validation-failure) and
`docs/specs/_built/workflow-validation/spec.md` (the eager `validateWorkflow`
checks, in `darkf-core/src/graph.ts`). Same enforcement home as the
`on`/`next` checks in `docs/specs/leaf-routing-validation/spec.md`.

## Problem

`output-validation` gave agent leaves a way to type their handoff output —
`AgentStateDef.outputType?: OutputSchema` (`darkf/src/core/types.ts`), checked
by the engine before `validate`, nudging in-session on failure. The engine
side is done. The authoring side never followed through: the field is
optional, nothing in `validateWorkflow` mentions it, and nothing in the docs
says an agent leaf should have one.

The predictable result is that no workflow uses it, and every downstream
script re-derives the claim shape by hand. Three independent confirmations:

1. `darkf/skills/darkf-writing-workflows/SKILL.md` — "Reading an agent
   claim off the handoff" instructs workflow authors to scan candidate
   shapes at the consumer:

   ```ts
   const claim = [handoff.output, handoff].find(
     (c) => c != null && typeof (c as Claim).verdict_field === "boolean",
   );
   ```

   Flat, nested under `output`, or hybrid — the skill codifies guessing as
   the standard pattern, because the producer side makes no promise.

2. Run `0a1b2ca3` (2026-11-16): `behavioral_verification` returned
   a hybrid verdict (`behavior_ok: true` plus a nested summary block); the
   consumer read it as invalid, `verify_completion` crashed `bad_verdict` on
   a healthy tree, and the repair loop tripped the composite's cycle budget.
   Root cause class: untyped claim, guessed wrong at the consumer.

3. Run `d1fbdf07` (2026-12-02/03): two `verify_red`
   bounces with `red_claim missing or malformed` — the agent did the red
   phase correctly but emitted the claim in a shape the verifier didn't
   parse; each bounce discarded the result and re-dispatched the whole
   `tdd_red` agent (~4 min each). Both self-healed only because the retry
   found the work already in place and returned `pre_satisfied`.

Every one of these is the same failure: the claim's shape is a contract
between two nodes, honored by neither the type system nor the validator.
`outputType` is the contract's natural home — it just isn't required, so it
isn't there.

## Design

### The rule

`validateWorkflow` gains one check: **an agent leaf without `outputType` is
a validation error.** Message names the leaf and the fix:

```
agent leaf 'Verify' has no outputType — every agent leaf must declare the
schema of its handoff output (OutputSchema; see output-validation). Scripts
that consume it should read handoff.output as that schema's type, not scan
candidate shapes.
```

Scope decisions, all inherited from `output-validation`'s reasoning:

- **Agent leaves only.** A script leaf's output comes from code the author
  wrote and controls; there is no LLM in the loop to misformat the claim.
- **Not a shape the engine picks.** `OutputSchema` stays the narrow
  `safeParse` interface. The workflow declares what its own claim looks
  like; darkf only refuses to run when the declaration is missing.
- **Failure handling is already built.** A `validation-failed` rejection
  nudges in-session (up to three times) before falling back to a fresh
  attempt, per `output-validation`. Mandatory `outputType` turns the
  "scribbled form" case from a full re-dispatch into a same-session
  correction, which is the entire point.

### Enforcement point

`validateWorkflow` (`darkf-core/src/graph.ts`), the same eager pass that
owns `dead-end-leaf` and the `on`/`next` ambiguity checks. Runs at
`darkf validate <ref>` before a run is started, so the error costs seconds,
not a dispatch. The engine's own load path calls the same function, so a
workflow smuggled past the CLI still fails fast.

### Zod adapter stays workflow-side

`output-validation` already ships the Zod adapter and the schema-first
pattern (schema in its own file, the workflow imports the built
`OutputSchema` value). This spec adds no new dependency and no new public
type — only a rule about a field that already exists.

## Migration

Every workflow in this repo must gain `outputType` on its agent leaves in
the change that lands the check, so the repo never contains a
non-conforming workflow: the handful of shipped workflows under
`darkf/examples/` (or equivalent), plus any workflow exercised by this
repo's own test suite.

Consumer repos (e.g. a downstream `build-backend` workflow, whose `tdd_red`,
`tdd_green`, `refactor`, `spec_compliance`, and generic lanes all dispatch
agents) backfill on their own schedule; until they do, `darkf validate`
fails in those repos with the message above, which is the intended
discovery mechanism — the same pattern as the `on`/`next` ambiguity check.

## Doc and skill updates

- `darkf/skills/darkf-writing-workflows/SKILL.md`: the "Reading an agent
  claim off the handoff" scanning pattern is deleted or inverted — with
  mandatory `outputType` the consumer knows the shape at type-check time;
  the scan-the-candidates workaround becomes an anti-pattern to document
  as historical (run `0a1b2ca3`). The skeleton gains an `outputType:` line
  on every agent state.
- `darkf/docs/concepts/node-types.md` and
  `darkf/docs/reference/core-types.md`: `outputType` flips from optional
  field to required-with-validation-error in the field tables.
- `darkf/docs/guides/write-your-first-workflow.md`: the walkthrough adds
  the schema step.

## Open decisions

- **Warning runway vs hard error.** `leaf-routing-validation` shipped hard
  and it was fine; the backfill here touches more repos. Default: hard
  error, matching the house pattern — `darkf validate` failing in a consumer
  repo is loud, actionable, and cheap to fix (one schema per agent state).
  Revisit only if a consumer repo's backfill stalls on a schema the author
  cannot write (e.g. genuinely free-form outputs, which should probably be
  scripts, not agents).
- **Whether `retries` should default to ≥1 on agent leaves now that
  validation failures consume attempts.** `output-validation` nudges
  in-session first, so a well-formed-schema mismatch should rarely burn a
  retry; leaving `retries` default at 0 matches today. Leaning no.
