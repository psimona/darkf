---
status: draft
---

# Healthy run exit status: a run that still works does not look failed

## Context

`darkf monitor` watches one time window. When the window ends and the run is
healthy, the command exits 6 (`detached-run-monitor`, CLI section). `--once`
does the same for a running run.

Shells and agent harnesses treat every non-zero exit as an error. A long run
therefore shows one false error per window. In a consumer repository, 57 of 89
error-like tool results in six sessions were this exit. Real errors hide among
them.

## Goals

A healthy run never shows as a failed command. A caller that needs the old
signal can ask for it.

## Non-goals

- NG-1: No change to the exit codes of the other `monitor` outcomes.
- NG-2: No change to the exit codes of `status`.
- NG-3: No change to the window, the polling, or the transition output.

## Requirements

- **REQ-1** (Must): When the window of `darkf monitor` ends and the run is
  healthy, the system shall exit 0.
- **REQ-2** (Must): When `darkf monitor --once` finds a running run, the system
  shall exit 0.
- **REQ-3** (Must): Where the caller passes `--distinct-running`, the system
  shall exit 6 in the cases of REQ-1 and REQ-2.
- **REQ-4** (Must): The system shall end the output of a still-running watch
  with a line that says the run is still running, so a reader can tell it from a
  succeeded run.
- **REQ-5** (Must): The command help, the `darkf-usage` skill, and the changelog
  shall state the new default and the flag.

## Constraints

- **CON-1**: `monitor` stays the only judge of run health. The caller still owns
  the window cadence (`detached-run-monitor`).

## Cut-lines

- One shared exit code table for `status` and `monitor`. The two tables give
  different meanings to the codes 3 to 6.

## Decisions, assumptions, open questions

Decisions:

- D-1: The default exits 0 and the old behavior is the opt-in. Most callers want
  to know whether the command worked.

Consequences of D-1:

- This is a breaking change. Without the flag, exit 0 means "succeeded or still
  running".
- A caller that treats exit 0 as success reports success too early. A caller
  that repeats the watch while the exit is 6 stops after one window.
- Each such caller must pass the flag or read the last line. This includes the
  skills that document the exit table, in this repository and in consumer
  repositories.

Open questions:

- OQ-1: Is `--distinct-running` the right flag name?

## Changelog

- 2026-12-05: First draft.
