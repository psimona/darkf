---
status: draft
---

# Run recording: keep every agent attempt — PRD

## Context

darkf reads the output of an agent and then discards it. Handoff files and
traces stay in the run folder, and the harness keeps its own session data
where it can remove or compact it. This feature keeps everything that an agent
did in the run folder, without slowing a run.

The **run recording** is everything that darkf keeps for one run, in its run
folder. It is the input for any tool that wants to study, convert, or move a
run: the files are the interface. Sending the recording elsewhere is not part
of this spec.

A **trajectory** is one agent session in the ATIF format. Converting a session
to a trajectory is a consumer task and is not part of this spec. OpenCode
records each subagent as a child session of the session that called it.

## Goals

Nothing an agent did is lost, and a run is never slower for it.

## Non-goals

- NG-1: OpenCode sessions that a person runs outside darkf, except the
  supervisor session of a run.
- NG-2: Requests from outside for specific traces.

## Requirements

### Record

- REQ-1 (Must): The system shall keep in the run recording the original harness
  export of every agent session of every attempt, subagents at every depth
  included, linked to the call that started each.
- REQ-2 (Must): The system shall keep in the run recording of every run its run
  files, registry entry, repository, workflow shape, and a copy of the workflow
  folder as it was at the start, without installed dependencies.
- REQ-3 (Must): The system shall record for every attempt its run, node, step,
  attempt number, prompt, input, output, outcome, harness, harness version,
  model, and the session id of the agent and of each subagent.
- REQ-4 (Must): The system shall name in the journal the session of each agent
  node.
- REQ-5 (Must): For every visit of an agent node, the system shall record in the
  journal a running total of its usage, failed attempts and nudges included: for
  each model, the input, output, cache read, and cache write tokens, and also the
  duration and the number of turns. It shall count only that visit, and shall
  record a value that the harness does not report as unknown.
- REQ-6 (Should): Where an estimated cost is available at execution, the system
  shall record it with the usage in the journal, as an estimate.
- REQ-7 (Must): The system shall give workflow authors a node that registers the
  spec of a run. When a workflow registers it, the system shall record the id, commit, and
  path of the spec, and copy all spec data into the run recording: the spec folder
  and each container `index.md` above it, as they are then. It shall mark a run
  without a registered spec as unbound. A failure of the node shall not fail the
  run.
- REQ-8 (Must): While a run has an active supervisor, the system shall record
  the supervisor session id, and shall keep in the run recording the export of
  that session as it is when the run ends.
- REQ-9 (Must): If any part of a trace cannot be captured, then the system shall
  mark the attempt as incomplete and state the reason.
- REQ-10 (Must): The system shall never delay a run, or change its outcome,
  because of trace export.

## Constraints

- CON-1: OpenCode controls its session data and can change it between versions.

## NFRs

- NFR-2: Each trace shall give every event its position within its session, so
  that attempts that share a session stay separate.

## Cut-lines

- Converting, checking, and sending the recording (a consumer owns it).
- Redaction rules.
- Trajectories for harnesses other than OpenCode. Their run files, usage, and
  supervisor exports are still recorded.

## Decisions, assumptions, open questions

- D-1: The system keeps the whole supervisor session. The `darkf-usage` skill
  warns the user. A user keeps a session out with an empty
  `CLAUDE_CODE_SESSION_ID` for the command that starts the run.
- D-2: The system keeps the original export of a Claude Code supervisor session
  now. Its trajectory follows later.
- D-4: The run recording only grows. A newer file replaces an older one.
- D-5: darkf owns the types of the record files. They live in the kit of the
  OSS package (`journal` REQ-9 to 12 own the kit entry).
- D-6: The engine is generic. A workflow registers its spec with a node, as it
  reports its plan.
- D-7: A run has at most one spec. The first named spec stays.
- A-1: The first supported OpenCode version is 2.3.
- A-2: On 2.3.0, darkf gets session ids only with the `step_finish` fix (commit
  `f115e90`, not merged).
- A-3: Run output holds only the parent session. Subagent traces come from
  OpenCode session data. Tested one level deep.
- A-4: darkf can resume a session for a later attempt.
- A-5: OpenCode can remove or compact session data before it is read.
- A-6: The registry entry is outside the run folder today, and the journal names
  no session.
- A-7: darkf detects only a Claude Code supervisor today.
- A-8: Today only the Claude Code runner records usage, in a file for each step.
  A retry or nudge replaces it, a failed process writes none, and it names no
  model. The journal holds no usage. OpenCode step events can hold tokens and
  cost.
- A-9: It is not known if the harnesses report only the new token counts for a
  resumed session, or if their input counts exclude cached tokens.
- A-10: No redaction rules exist yet. A recording can contain secrets. Only
  trusted runs and consumers are acceptable.
- A-12: The copy of the workflow folder misses code that a workflow takes from
  outside that folder.

## Changelog

- 2026-11-28: New spec, from earlier specs on capture, sync, lifecycle, and
  conversion.
- 2026-11-29: The journal holds a usage total for each visit (REQ-5, REQ-6). A
  workflow registers its spec with a node (REQ-7).
- 2026-12-04: Renamed from `upload`. The spec keeps the record. Convert,
  check, and send moved to a consumer spec outside this repository. The old
  changelog numbers are not carried over. Back to draft: amended after the
  approval, so it needs re-approval.
