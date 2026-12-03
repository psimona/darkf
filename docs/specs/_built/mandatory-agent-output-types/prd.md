---
status: approved
feature: mandatory-agent-output-types
title: Mandatory outputType on agent leaves
related: [output-validation, leaf-routing-validation, workflow-validation]
---

# PRD: Mandatory `outputType` on agent leaves

## Context

`output-validation` added `AgentStateDef.outputType`. The engine checks it before `validate` and nudges the agent in the same session when the output has the wrong shape. The field is optional. No shipped workflow sets it.

Without a declared shape, each script that reads an agent claim guesses the shape. The `darkf-writing-workflows` skill even teaches this guess. Two runs show the cost:

- Run `0a1b2ca3` crashed `verify_completion` with `bad_verdict` on a healthy tree. The agent sent a hybrid verdict and the consumer read it as invalid.
- Run `d1fbdf07` bounced twice with `red_claim missing or malformed`. Each bounce threw away finished work and re-dispatched the agent for about 4 minutes.

A declared `outputType` turns both failures into a same-session correction. It only works if every agent leaf declares one. This PRD makes the declaration mandatory and checks it before a run starts.

## Goals

- A workflow author finds a missing agent output schema in seconds, before any dispatch.
- Every agent leaf in this repo declares the shape of its output.

## Non-goals

- NG-1: The system will not judge how strict a declared schema is. A schema that accepts any value still satisfies the rule.
- NG-2: The system will not require `outputType` on script leaves. Their output comes from author-written code.
- NG-3: The system will not pick or generate a schema for the author. `OutputSchema` stays the narrow `safeParse` interface.
- NG-4: This change will not backfill consumer repos. They find the gap through the failing check.
- NG-5: This change will not alter the default of `retries` on agent leaves.

## Requirements

### Authoring check

- REQ-1 (Must): As a workflow author, I want `darkf validate` to reject an agent leaf with no `outputType`, so that I learn about the gap before a run.
  - When `darkf validate` loads a workflow with an agent leaf that has no `outputType`, the system shall report a failure on the "workflow structure" check and exit non-zero.
  - The system shall report every offending leaf in one pass, including leaves nested inside composites.
  - The failure line shall name the leaf and say that every agent leaf must declare an output schema.
  - If an agent leaf sets `outputType` to a value without a `safeParse` function, then the system shall report that leaf the same way.
- REQ-2 (Must): As a workflow author, I want `darkf run` to refuse a workflow that fails REQ-1, so that no dispatch happens on an invalid definition.
  - If a workflow has an agent leaf with no `outputType`, then the system shall end the run as crashed with kind `invalid-workflow` and dispatch zero leaves.
- REQ-3 (Must): As a workflow author, I want script leaves to stay unchanged, so that scripts need no schema.
  - Where a leaf is a script leaf, the system shall accept the leaf with or without `outputType`.

### Migration

- REQ-4 (Must): As a maintainer, I want every workflow in this repo to pass the new check, so that the repo never holds a non-conforming workflow.
  - The system shall pass `darkf validate` for each workflow under `darkf/examples/` and `darkf/workflows/`.
  - The system shall pass this repo's test suite, with no test fixture relying on an agent leaf without `outputType`.

### Guidance

- REQ-5 (Should): As a workflow author, I want the docs and the writing skill to say the field is required, so that I write it the first time.
  - The `darkf-writing-workflows` skill shall show `outputType` on every agent state in its skeleton.
  - The skill shall no longer teach scanning candidate shapes to read a claim.
  - The concept, reference and first-workflow guide pages shall list `outputType` as required for agent leaves.

## Constraints

- CON-1: The change that adds the check also carries the backfill from REQ-4. The two never land apart.
- CON-2: The check uses the existing `OutputSchema` interface from `output-validation`. It adds no new public type and no new dependency.

## NFRs

- NFR-1: The check adds no extra pass over the workflow. It runs inside the existing `validateWorkflow` loop.
- NFR-2: The check runs in `darkf validate` and in `run()` from one shared code path, so the two never disagree.

## Cut-lines

- A warning mode before the hard error.
- A lint that flags schemas which accept any value.
- A helper that types the consumer script from the declared schema.

## Decisions, assumptions, open questions

- D-1: The check is a hard error, not a warning. `leaf-routing-validation` shipped the same way and consumer backfill costs one schema per agent state. Revisit only if a consumer repo cannot write a schema because its output is truly free-form. Such a leaf is probably a script.
- D-2: `retries` keeps its default of 0. `output-validation` nudges in-session first, so a shape mismatch rarely burns a retry.
- D-3: A leaf is non-conforming when `outputType` is absent or has no `safeParse` function. Without the second test, a typo such as `outputType: {}` would pass.
- A-1: The in-session nudge from `output-validation` is shipped and works as that spec describes. The code confirms it: `outputType` is in `darkf/src/core/types.ts` and `darkf/src/engine/run.ts`.
- A-2: About 71 agent fixtures in tests (`run.test.ts` 45, `graph.test.ts` 12, `doctor.test.ts` 8, `detached.test.ts` 4, two kit tests 1 each) will fail the check. The source spec did not count them. REQ-4 covers them.
- OQ-1: Should the kit ship a named "accept anything" schema for tests and free-form leaves? Recommendation: no. It gives authors an easy way to defeat the rule (NG-1). Tests define a local one-line schema instead.

## Changelog

- 2026-12-03: Draft from `spec.md` (commit 83de58c).
