---
status: approved
feature: mandatory-agent-output-types
title: Mandatory outputType on agent leaves — design
prd: prd.md
---

# Design: Mandatory `outputType` on agent leaves

## Need

Agent leaves can declare an output schema, and almost none do. Consumers guess the claim shape and runs fail on guesses (REQ-1, REQ-2). The workflow check must reject a missing schema before any dispatch. The repo must migrate in the same change (REQ-4). Docs must stop teaching the guess (REQ-5).

## Success criteria

- `darkf validate` on an agent leaf with no `outputType` exits non-zero and names the leaf. (REQ-1)
- One run of `darkf validate` lists all offending leaves, nested ones included. (REQ-1)
- `run()` on the same workflow returns a crash of kind `invalid-workflow` with zero dispatches. (REQ-2)
- A script leaf with no `outputType` passes. (REQ-3)
- `darkf validate` passes for all 13 agent leaves under `darkf/examples/` and `darkf/workflows/`, and the full test suite passes. (REQ-4)
- The skill skeleton shows `outputType:` on each agent state and no scan-the-candidates code. (REQ-5)
- The check adds no second loop over the registry. (NFR-1)

## Domain types

Module `darkf/src/core` owns the rule. The CLI and the engine read the result.

- **Changed:** `WorkflowValidationError` in `graph.ts` gains one variant: `{ kind: "missing-output-type"; state: string }`. It follows `missing-model` and `missing-runner`. The engine and CLI already carry the union as data.
- **Unchanged:** `AgentStateDef.outputType` stays optional in the TypeScript type. Making it required in the type would break every fixture at compile time and would not catch a value that fails at runtime. The validator is the single gate. (D-3)
- **Changed:** `describeValidationError` in `darkf/src/cli/index.ts` gains a case for the new kind. The switch has no default, so the compiler forces this edit.

No new public type. (CON-2)

## Core logic

Owner: `validateWorkflow` in `darkf/src/core/graph.ts`.

Inside the existing per-leaf loop, in the `def.type === "agent"` branch that already checks the model, add one rule. A leaf conforms when `outputType` is an object whose `safeParse` is a function. Any other value pushes `{ kind: "missing-output-type", state: id }`. (REQ-1, D-3)

- **Composites.** The loop walks the flat registry, so nested leaves are covered with no extra code. (REQ-1)
- **Script leaves.** The branch is agent-only. Script leaves are never touched. (REQ-3)
- **All errors at once.** The function already collects instead of stopping at the first error. (REQ-1)
- **No runner dependence.** The rule does not read `runners`, so it runs even when the caller passes none. This differs from the runner checks and matches `missing-model`.
- **One path.** `darkf validate` and `run()` both call this function. `run()` turns any error into `invalid-workflow` before the first dispatch. (REQ-2, NFR-2)

Message text, owned by `describeValidationError`:

```
"Verify": agent leaf has no outputType — declare the schema of its handoff output (OutputSchema, see output-validation)
```

This matches the one-line style of its neighbours. The longer advice about reading `handoff.output` moves to the skill.

### Alternatives considered

- **Required field in the TypeScript type.** Rejected. It does not catch `outputType: {}` or a cast value. It also breaks about 71 test fixtures at compile time with no better message.
- **Warning first.** Rejected for now. See PRD D-1.
- **Reject schemas that accept any value.** Not possible in general. NG-1.

## Failure behavior

- **Missing schema at validate time:** exit 1, one line per leaf. (REQ-1)
- **Missing schema at run time:** crash `invalid-workflow`, step 0, no journal of dispatches. (REQ-2)
- **Agent output that does not match its schema:** unchanged. `output-validation` nudges up to three times in the same session, then falls back to a fresh attempt. This is where the benefit of the rule shows. (PRD A-1)
- **A permissive schema:** accepted. The rule guarantees a declaration, not a good one. (NG-1)

## Migration (REQ-4, CON-1)

All in the landing change. Order matters so each commit stays green:

1. Add the schema to the 13 agent leaves. Put each schema in its own file next to its workflow, built with `zodOutputType` from `darkf/src/kit/validation/zod.ts`. Import the built value in `workflow.ts`.
   - `darkf/examples/`: `article-classifier` 1, `haiku-commit` 1, `haiku-readme` 2, `task-queue` 1.
   - `darkf/workflows/`: `dev-loop` 6, `series-ordering` 2.
2. For `dev-loop`, derive each schema from the claim its consumer script reads today. Read the consumer scripts first. Do not invent new fields.
3. Update the test fixtures. Tests that use `run()` or `validateWorkflow` need a schema on each agent leaf. Add one local helper in a shared test file that returns a minimal schema, and use it in the fixtures. Do not export it from the kit. (PRD OQ-1)
4. Add the new check and its tests: absent, malformed value, nested in a composite, script leaf exempt, several offenders in one pass, and `run()` crashing with zero dispatches.
5. Run `darkf validate` over every workflow, then the full suite.

Consumer repos fail loudly on their next `darkf validate`. That is the intended discovery path. (NG-4)

## Docs and skill (REQ-5)

- `darkf/skills/darkf-writing-workflows/SKILL.md`: delete "Reading an agent claim off the handoff". Replace it with a short rule: read `handoff.output` as the declared schema type. Keep a one-paragraph note on run `0a1b2ca3` as the reason. Add `outputType:` to every agent state in the skeleton. Change the "optional `outputType`" paragraph to "required".
- `darkf/docs/concepts/node-types.md` and `darkf/docs/reference/core-types.md`: mark the field required with a validation error.
- `darkf/docs/guides/write-your-first-workflow.md`: add a schema step before the first agent state.
- `darkf/docs/concepts/failure-modes.md`: add the new validation error to the list, if that page lists validation errors.

## Assumptions and risks

- **Rubber-stamp schemas.** Authors may satisfy the rule with a schema that accepts anything. Mitigation: the skill shows a real example, and the PRD cut-line leaves a lint for later. (NG-1)
- **Consumer backfill friction.** One schema per agent state. Mitigation: the error names the leaf, and the skill skeleton shows the pattern.
- **Test-fixture churn.** About 71 fixtures change. The change is mechanical and goes through one helper. (PRD A-2)
- **`dev-loop` schemas.** A wrong schema would reject good agent output and cost nudges at run time. Mitigation: derive from the consumer scripts and run `dev-loop` tests before merge.
