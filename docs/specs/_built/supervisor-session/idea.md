---
status: approved
appetite: small
---

# Record the supervisor session in `workflow-start`

## Problem

A darkf run does not record which agent session launched it. A reader that wants
to trace the supervising session cannot tell which session id applies or which
harness holds that session. The run's own journal lacks this fact, so an adapter
must get it from outside the run folder.

## Goals

- G-1: A run's `workflow-start` record names the supervising session id and its
  harness when the launching shell carries a harness signal.
- G-2: Readers get the pair from the run fold and see it in `darkf report`, so
  they know which session store to query without parsing raw journal lines.

## Core elements

- E-1: `WorkflowStartBody` gains two optional fields, `supervisorSessionId` and
  `supervisorHarness`. Core owns one harness-neutral signal table:
  `CLAUDE_CODE_SESSION_ID` → `claude-code` and `OPENCODE_SESSION_ID` → `opencode`.
  The table takes the first row with a non-empty value. An unset or empty
  variable falls through to the next row. With no match, both fields stay
  absent. `darkf start` and `darkf run` detect the signal at launch and pass it
  to the engine, which writes both fields into the `workflow-start` body.
  - Confirmed by: with `OPENCODE_SESSION_ID=ses_test`, launch a run with
    `darkf run` or `darkf start`. Then `head -1
    .darkf/run/<runId>/record/journal.jsonl` shows
    `"supervisorSessionId":"ses_test","supervisorHarness":"opencode"`. With both
    variables unset or empty, both fields are absent. With one variable empty
    and the other set, the set row wins. The same check with
    `CLAUDE_CODE_SESSION_ID` records `claude-code`.
- E-2: The run fold (`RunDigest`) exposes `supervisorSessionId` and
  `supervisorHarness` when present and omits them when absent. `darkf report`
  prints one `supervisor: <harness> <id>` line after `run:` when present and
  prints no line when absent.
  - Confirmed by: `darkf report` on the run from E-1 prints
    `supervisor: opencode ses_test`. On a run with no signal, it prints no
    supervisor line.

- E-3: Launch detection reads the shared user config at
  `~/.config/darkf/config.json`, with `XDG_CONFIG_HOME` respected. Recording is
  opt-in: the boolean key `recordSupervisorSession: true` enables detection for
  every run. An absent, `false`, corrupt, or wrong-typed value omits both fields
  whatever the env says. Reason: one user setting opts in to recording for
  every run.
  - Confirmed by: launch a run with `OPENCODE_SESSION_ID=ses_test` without the
    key. Then `head -1 .darkf/run/<runId>/record/journal.jsonl` shows neither
    field. Set `{"recordSupervisorSession": true}`, repeat, and both fields
    appear.

## Interaction and reporting surfaces

- **Launch (`darkf start`, `darkf run`)**: reads the env signal at launch.
  Arguments, output, and exit codes do not change.
- **Journal (`workflow-start`, line 1)**: carries `supervisorSessionId` and
  `supervisorHarness` when detected. External adapters read the pair to choose
  the session store: OpenCode session data for `opencode`, Claude Code session
  files for `claude-code`.
- **Run fold (`RunDigest`)**: returns both fields to typed readers.
- **Config file**: `~/.config/darkf/config.json` holds the new
  `recordSupervisorSession` boolean. `true` turns detection on for every run;
  the default is off.
- **`darkf report`**: prints one `supervisor:` line when the fields are present.

## Non-goals

- Registry entry fields and plugin discovery. `run-discovery` owns them.
- Showing the supervisor in `darkf status`, the plugin overlay, or other views.
- Trace capture, or reading the contents of the supervisor session.
- Resuming or controlling the supervisor session.
- Harnesses outside the signal table.
- Harness-specific session lookup in core.
- A project-level config or a per-harness opt-out.

## Existing behavior

- `journal` owns the record registry, envelope, `workflow-start` body, and the
  `JOURNAL_FORMAT_VERSION` rule (`journal` REQ-2, REQ-4, D-12). This idea adds
  two optional fields to `workflow-start`.
- `journal` REQ-8 owns the run fold and `darkf report` identity lines. This idea
  adds the supervisor fields to them.
- `agent-telemetry` owns the per-dispatch `model` field on `node-started`. This
  idea adds run-level supervisor identity, not dispatch identity.
- The `darkf-usage` skill carries no guidance on supervisor recording. This
  idea keeps the skill unchanged.
- `self-update` owns the user config file and its XDG path (`self-update`
  REQ-2, D-6). This idea adds one key to the same file.

## Platform principles

- Core owns one harness-neutral signal table. Each row names one env var and
  one harness. Adding a harness adds one row.
- An unset or empty variable falls through to the next row. Detection reads
  from the environment only when the user config opts in.
- `recordSupervisorSession: true` in the user config enables detection for
  every run. A missing or corrupt config reads as the default (off) and never
  fails a run.
- The `darkf-usage` skill carries no guidance on supervisor recording. The
  config key is the only opt-in.
- Optional fields do not raise `JOURNAL_FORMAT_VERSION` (`journal` D-12).
- The engine writes `workflow-start`. Workflows never write or see the fields.
- Core holds no harness-specific session lookup. A consumer resolves the
  session from the harness and id pair.

## Decisions

- D-1: This is a standalone idea for the journal fields only. The registry entry
  and plugin discovery stay in `run-discovery`. Reason: the journal fields are
  useful alone and keep this change small.
- D-2: `workflow-start` carries two optional fields, `supervisorSessionId` and
  `supervisorHarness`. Reason: a session id is meaningful only to its harness,
  and the pair tells an adapter which session store to query.
- D-3: The signal table reads `CLAUDE_CODE_SESSION_ID` as `claude-code` and
  `OPENCODE_SESSION_ID` as `opencode`, with the first non-empty match winning.
  Reason: both harnesses confirm these env vars reach tool subprocesses.
  Claude Code docs, row `CLAUDE_CODE_SESSION_ID`
  (https://code.claude.com/docs/en/env-vars): "Set automatically to the current
  session ID in Bash and PowerShell tool subprocesses". OpenCode PR #51975
  (https://github.com/anomalyco/opencode/pull/51975):
  "`OPENCODE_SESSION_ID=<current session>` ... set only for shell-tool commands,
  including background commands".
- D-4: `darkf start` and `darkf run` detect the signal at launch and pass it to
  the engine. The engine writes both fields into `workflow-start`. Reason: the
  engine owns every journal write.
- D-5: The run fold exposes both fields, and `darkf report` prints one
  `supervisor:` line when present. Reason: typed readers get the pair, and one
  command confirms the change without code.
- D-6: `darkf status`, plugin fields, and exit codes stay unchanged. Reason:
  keep the change to the run record and its reader.
- D-7: The user config key `recordSupervisorSession: true` is the only
  opt-in. Absent, `false`, or any other value omits both fields. The key is
  opt-in only and shares the existing `~/.config/darkf/config.json` file. The
  `darkf-usage` skill stays silent on recording. Reason: one setting covers
  every run and keeps recording off until the user asks for it.

## Open questions

- OQ-1: What is the OpenCode version floor for `OPENCODE_SESSION_ID`? The
  `verify-opencode-session-env` ticket found `v1.18.35` lacks the variable and
  current `v2.4.5` has it. Recommended answer: record the env var when present
  and add no version check, because a missing signal already leaves the fields
  absent.
