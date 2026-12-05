---
status: draft
---

# Plan loop: walk a plan one task at a time, and report each step to the journal — PRD

## Context

Many workflows have one shape: a plan step makes a list of tasks, and a loop
sends each task to the work nodes, one at a time, until none is left. Today
every author builds that loop by hand. `dev-loop` does it with the scripts
`dispatch.ts` and `mark-done.ts`. The hand-built loop has no common record. A
reader of the journal sees node events, and cannot tell which task a run is on,
how many are done, or which one failed.

The plan format exists (`TaskList`, `parseTaskList`). The node that records a
plan exists as a spec (`report-nodes`). This spec adds the loop: the nodes that
change task status, and the progress records that they write.

## Goals

A workflow author gets a plan loop that survives a crash, and a reader of the
journal can tell from the journal alone which task a run is on and how far the
plan has come.

## Non-goals

- NG-1: Making the plan. A plan agent and a validation script do that.
- NG-2: Running tasks in parallel. The loop sends one task at a time.
- NG-3: Sizing `maxCycles` from the plan. A workflow is static and built before
  the plan exists. The author sizes a lane for the worst case of one task.
- NG-4: Showing the records. A consumer owns that.

## Requirements

### The loop

- REQ-1 (Must): When the loop node is entered, the system shall pick the first
  task of the plan whose status is `pending`, set it to `in-progress`, write the
  plan back, and send the task, its position, and the task count to the next
  node.
- REQ-2 (Must): When the loop node is entered and a task is already
  `in-progress`, the system shall send that same task again. A crash between
  two entries shall lose no task and repeat no finished one.
- REQ-3 (Must): When no task is `pending` and none has failed, the system shall
  end the loop with the event `plan_exhausted`.
- REQ-4 (Must): When no task is `pending` and a task has failed, the system
  shall end the loop with the event `blocked` and the ids of the failed tasks.
- REQ-5 (Must): The system shall give workflow authors a node that sets the
  current task to `done` or `failed` and writes the plan back before the loop is
  entered again.
- REQ-6 (Must): If the plan file is missing or fails `parseTaskList`, then the
  loop node shall end with the event `blocked` and the reason.

### The records

- REQ-7 (Must): When a task changes status, the system shall write a
  `plan-progress` record to the journal (`journal` REQ-7): the task id, the old
  and the new status, the position, and the task count.
- REQ-8 (Must): When the plan is accepted at the start of the loop, the system
  shall record it as a `plan-submission` through the node of `report-nodes`.
- REQ-9 (Must): If a record fails to write, then the loop shall send the same
  events as without the record, and the run shall not fail (`journal` REQ-8).
- REQ-10 (Must): A reader that reads the journal alone shall be able to tell the
  current task, the count of done tasks, and the failed tasks, without reading
  the plan file.

### Shipped workflows and authors

- REQ-11 (Must): `dev-loop` shall use the loop and finish nodes in place of its
  scripts `dispatch.ts` and `mark-done.ts`, with the same events.
- REQ-12 (Must): The workflow authoring skill and the documentation shall show
  the loop, with one example, and the rule for sizing a lane (NG-3).

## Cut-lines

- A resume command that restarts a run at its current task
  (`resume-from-journal`). REQ-2 only makes the loop safe to re-enter.
- Plans that change while the loop runs, beyond a new revision from
  `report-nodes`.

## Decisions, assumptions, open questions

- D-1: The plan file is the state of the loop. The journal is the report. The
  loop never reads the journal to decide the next task.
- D-2: One task at a time keeps the budget of a lane bounded by one task.
- D-3: This spec replaces `item-loop-convention`, which proposed a helper that
  was never built. It took the shape from `dev-loop`.
- A-1: The `TaskList` of `task-list-json` has the statuses `pending`,
  `in-progress`, `done`, and `failed`.
- OQ-1: `report-nodes` REQ-7 records the whole plan at each status change. This
  spec writes `plan-progress` for the same change. Which one owns it? Option (a):
  `plan-progress` owns status changes and `report-nodes` records the plan only
  when its shape changes. Option (b): keep both. The working choice is (a).
- OQ-2: Whether the loop is one node with a mode, or two nodes (pick, finish).
- OQ-3: `report-nodes` OQ-2: a task `in-progress` at the end of a run. Does the
  loop set it to `failed` when the run ends?

## Changelog

- 2026-12-05: New draft.
