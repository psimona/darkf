---
status: draft
---

# Report nodes: workflows record their spec and their plan in the run — PRD

## Context

A run of a workflow has two kinds of progress. The engine knows the workflow
and writes each step to the journal (`journal`). A **plan** is a list of tasks
that only the workflow knows, and a **spec** is the document that a run builds
against. darkf gives workflow authors two nodes for this: one records the plan
of a run and each change to it, and one registers the spec of a run. Each node
writes its own typed record to the journal (`journal` REQ-7). A reader of the
journal, such as a viewer or a status tool, can then show the plan and the
spec.

This spec defines the nodes, makes the workflows that darkf ships use them,
and tells authors how.

`dev-loop` has a spec and a plan. It writes the plan to a task list, and changes
task states there. `series-ordering` has a spec and no plan.

## Goals

A run of a shipped workflow shows its spec, and its plan where it has one, in
its journal, and an author can add both to another workflow.

## Non-goals

- NG-1: Reading or showing the records. A consumer owns that.
- NG-2: A plan for a workflow that has none.
- NG-3: Watching plan files. The workflow reports the plan.

## Requirements

### The nodes

- REQ-1 (Must): The system shall give workflow authors a node that records the
  plan of a run and its changes: its tasks with id, title, status, priority,
  dependencies, and the requirements that they satisfy.
- REQ-2 (Must): When the node records a changed plan, the system shall write a
  `plan-submission` record that holds the whole plan at a new numbered
  revision.
- REQ-3 (Must): The system shall give workflow authors a node that registers
  the spec of a run. When a workflow registers it, the system shall write a
  `spec-registration` record with the spec id, and shall copy the spec data
  into the run recording (`run-recording` REQ-7).
- REQ-4 (Must): A failed node shall not fail the run or change its outcome.

### Shipped workflows

- REQ-5 (Must): When a `dev-loop` run starts, the system shall register its
  spec before the first agent node.
- REQ-6 (Must): When the plan of a `dev-loop` run passes validation, the system
  shall record that plan.
- REQ-7 (Must): When the status of a task changes in a `dev-loop` run, the
  system shall record the changed plan.
- REQ-8 (Must): When a `series-ordering` run starts, the system shall register
  its spec before the first agent node.
- REQ-9 (Must): If the record of a spec or a plan fails, then a shipped
  workflow shall continue with the same events as without the record.

### Authors

- REQ-10 (Must): The workflow authoring skill and the documentation shall show
  how to register a spec and how to record a plan, with an example of each.

## Cut-lines

- Workflows in other repositories. Their owners add the nodes.

## Decisions, assumptions, open questions

- D-1: A run has at most one spec. The first spec that is named stays.
- D-2: The engine is generic. A workflow registers its spec with a node, as it
  records its plan.
- A-1: Today `dev-loop` names its spec with a constant in the workflow files.
- OQ-1: A spec registration records a spec id. The specs of this repository have
  no id. What id does a spec without one get: none, its folder name, or its
  path?
- OQ-2: `dev-loop` can end with a task in progress. Does it record that task as
  failed before the run ends?

## Changelog

- 2026-11-29: New draft.
- 2026-12-04: The nodes themselves moved here from the tracking and upload
  specs (they now write journal records, `journal` REQ-7). The text no longer
  names a service. Renumbered.
