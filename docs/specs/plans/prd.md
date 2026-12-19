---
status: draft
---

# Plans: record a run's plan and spec, and walk it one task at a time — PRD

> Consolidated 2026-12-18 from `report-nodes` (drafted 2026-11-29) and
> `plan-loop` (drafted 2026-12-05). Same combined scope, one spec;
> requirements are grouped in two slices — A records the plan and the
> spec, B walks the plan. The former cross-spec question about who owns
> a status-change record is resolved here as D-5.

## Context

A run of a workflow has two kinds of progress. The engine knows the
workflow and writes each step to the journal (`journal`). A **plan** is
a list of tasks that only the workflow knows, and a **spec** is the
document that a run builds against.

darkf gives workflow authors the nodes for both halves:

- **Recording (slice A)** — one node registers the spec of a run, one
  records the plan and each change to it. Each writes its own typed
  record to the journal (`journal` REQ-7). A reader of the journal,
  such as a viewer or a status tool, can then show the plan and the
  spec.
- **Looping (slice B)** — a loop sends each task of the plan to the
  work nodes, one at a time, until none is left, and reports each step
  to the journal. Today every author builds that loop by hand:
  `dev-loop` does it with the scripts `dispatch.ts` and `mark-done.ts`.
  The hand-built loop has no common record. A reader of the journal
  sees node events, and cannot tell which task a run is on, how many
  are done, or which one failed.

The plan format exists (`TaskList`, `parseTaskList` —
`task-list-json`). This spec defines the nodes, wires the shipped
workflows to them, and tells authors how.

`dev-loop` has a spec and a plan. It writes the plan to a task list,
and changes task states there. `series-ordering` has a spec and no
plan.

## Goals

A run of a shipped workflow shows its spec, and its plan where it has
one, in its journal. A reader of the journal alone can tell the current
task and how far the plan has come. An author can add both to another
workflow.

## Non-goals

- NG-1: Making the plan. A plan agent and a validation script do that.
- NG-2: Running tasks in parallel. The loop sends one task at a time.
- NG-3: Sizing `maxCycles` from the plan. A workflow is static and
  built before the plan exists. The author sizes a lane for the worst
  case of one task.
- NG-4: Reading or showing the records. A consumer owns that.
- NG-5: A plan for a workflow that has none.
- NG-6: Watching plan files. The workflow reports the plan.

## Requirements — slice A: recording

- REQ-1 (Must): The system shall give workflow authors a node that
  records the plan of a run and its changes: its tasks with id, title,
  status, priority, dependencies, and the requirements that they
  satisfy.
- REQ-2 (Must): When the node records a changed plan, the system shall
  write a `plan-submission` record that holds the whole plan at a new
  numbered revision.
- REQ-3 (Must): The system shall give workflow authors a node that
  registers the spec of a run. When a workflow registers it, the system
  shall write a `spec-registration` record with the spec id.
- REQ-4 (Must): A failed node shall not fail the run or change its
  outcome.

### Shipped workflows

- REQ-5 (Must): When a `dev-loop` run starts, the system shall register
  its spec before the first agent node.
- REQ-6 (Must): When the plan of a `dev-loop` run passes validation,
  the system shall record that plan.
- REQ-7 (Must): When the status of a task changes in a `dev-loop` run,
  the system shall record the changed plan.
- REQ-8 (Must): When a `series-ordering` run starts, the system shall
  register its spec before the first agent node.
- REQ-9 (Must): If the record of a spec or a plan fails, then a shipped
  workflow shall continue with the same events as without the record.

### Authors

- REQ-10 (Must): The workflow authoring skill and the documentation
  shall show how to register a spec and how to record a plan, with an
  example of each.

## Requirements — slice B: looping

- REQ-11 (Must): When the loop node is entered, the system shall pick
  the first task of the plan whose status is `pending`, set it to
  `in-progress`, write the plan back, and send the task, its position,
  and the task count to the next node.
- REQ-12 (Must): When the loop node is entered and a task is already
  `in-progress`, the system shall send that same task again. A crash
  between two entries shall lose no task and repeat no finished one.
- REQ-13 (Must): When no task is `pending` and none has failed, the
  system shall end the loop with the event `plan_exhausted`.
- REQ-14 (Must): When no task is `pending` and a task has failed, the
  system shall end the loop with the event `blocked` and the ids of the
  failed tasks.
- REQ-15 (Must): The system shall give workflow authors a node that
  sets the current task to `done` or `failed` and writes the plan back
  before the loop is entered again.
- REQ-16 (Must): If the plan file is missing or fails `parseTaskList`,
  then the loop node shall end with the event `blocked` and the reason.

### The records

- REQ-17 (Must): When a task changes status, the system shall write a
  `plan-progress` record to the journal (`journal` REQ-7): the task id,
  the old and the new status, the position, and the task count.
- REQ-18 (Must): When the plan is accepted at the start of the loop,
  the system shall record it as a `plan-submission` through the slice A
  node.
- REQ-19 (Must): If a record fails to write, then the loop shall send
  the same events as without the record, and the run shall not fail
  (`journal` REQ-8).
- REQ-20 (Must): A reader that reads the journal alone shall be able to
  tell the current task, the count of done tasks, and the failed tasks,
  without reading the plan file.

### Shipped workflows and authors

- REQ-21 (Must): `dev-loop` shall use the loop and finish nodes in
  place of its scripts `dispatch.ts` and `mark-done.ts`, with the same
  events.
- REQ-22 (Must): The workflow authoring skill and the documentation
  shall show the loop, with one example, and the rule for sizing a lane
  (NG-3).

## Cut-lines

- Workflows in other repositories. Their owners add the nodes.
- A resume command that restarts a run at its current task
  (`resume-from-journal`). REQ-12 only makes the loop safe to re-enter.
- Plans that change while the loop runs, beyond a new revision from
  slice A.

## Decisions, assumptions, open questions

- D-1: A run has at most one spec. The first spec that is named stays.
- D-2: The engine is generic. A workflow registers its spec with a
  node, as it records its plan.
- D-3: The plan file is the state of the loop. The journal is the
  report. The loop never reads the journal to decide the next task.
- D-4: One task at a time keeps the budget of a lane bounded by one
  task.
- D-5: Status changes belong to `plan-progress` (REQ-17). The whole
  plan is recorded as a `plan-submission` (REQ-2, REQ-18) only when its
  shape changes, not on every status change. (Resolves the former
  `plan-loop` OQ-1; the working choice there, now locked.)
- D-6: Slice B replaces `item-loop-convention`, which proposed a helper
  that was never built. It took the shape from `dev-loop`.
- A-1: Today `dev-loop` names its spec with a constant in the workflow
  files.
- A-2: The `TaskList` of `task-list-json` has the statuses `pending`,
  `in-progress`, `done`, and `failed`.
- OQ-1: A spec registration records a spec id. The specs of this
  repository have no id. What id does a spec without one get: none, its
  folder name, or its path?
- OQ-2: `dev-loop` can end with a task in progress. Does the loop set
  it to `failed` when the run ends?
- OQ-3: Is the loop one node with a mode, or two nodes (pick, finish)?

## Changelog

- 2026-11-29: `report-nodes` draft. 2026-12-04: the nodes themselves
  moved there from the tracking and upload specs (they now write
  journal records, `journal` REQ-7).
- 2026-12-05: `plan-loop` draft.
- 2026-12-18: consolidated into this spec. Renumbered into slices A
  and B; the two requirement sets are otherwise unchanged. The former
  `report-nodes` REQ-3 clause that copied the spec data into the run
  recording is dropped with the deleted `run-recording` draft.
