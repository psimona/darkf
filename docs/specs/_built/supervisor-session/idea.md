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
  The table stops at the first row with a value. An explicitly set empty value
  stops detection and records nothing, even when another row has a value. An
  unset variable falls through to the next row. With no match, both fields stay
  absent. `darkf start` and `darkf run` detect the signal at launch and pass it
  to the engine, which writes both fields into the `workflow-start` body.
  - Confirmed by: with `OPENCODE_SESSION_ID=ses_test`, launch a run with
    `darkf run` or `darkf start`. Then `head -1
    .darkf/run/<runId>/record/journal.jsonl` shows
    `"supervisorSessionId":"ses_test","supervisorHarness":"opencode"`. With
    `OPENCODE_SESSION_ID=` empty, both fields are absent. With both variables
    set and one set empty, both fields are still absent. The same check with
    `CLAUDE_CODE_SESSION_ID` records `claude-code`.
- E-2: The run fold (`RunDigest`) exposes `supervisorSessionId` and
  `supervisorHarness` when present and omits them when absent. `darkf report`
  prints one `supervisor: <harness> <id>` line after `run:` when present and
  prints no line when absent.
  - Confirmed by: `darkf report` on the run from E-1 prints
    `supervisor: opencode ses_test`. On a run with no signal, it prints no
    supervisor line.

- E-3: Launch detection reads the shared user config at
  `~/.config/darkf/config.json`, with `XDG_CONFIG_HOME` respected. The boolean
  key `recordSupervisorSession: false` omits both fields for every run, whatever
  the env says. An absent, `true`, corrupt, or wrong-typed value keeps the env
  detection. Reason: a user can opt out once instead of on every command.
  - Confirmed by: set `{"recordSupervisorSession": false}` in the config file
    and launch a run with `OPENCODE_SESSION_ID=ses_test`. Then `head -1
    .darkf/run/<runId>/record/journal.jsonl` shows neither field. Remove the key
    and repeat, and both fields appear.

## Interaction and reporting surfaces

- **Launch (`darkf start`, `darkf run`)**: reads the env signal at launch.
  Arguments, output, and exit codes do not change.
- **Journal (`workflow-start`, line 1)**: carries `supervisorSessionId` and
  `supervisorHarness` when detected. External adapters read the pair to choose
  the session store: OpenCode session data for `opencode`, Claude Code session
  files for `claude-code`.
- **Run fold (`RunDigest`)**: returns both fields to typed readers.
- **Config file**: `~/.config/darkf/config.json` holds the new
  `recordSupervisorSession` boolean. `false` turns detection off for every run.
- **`darkf-usage` skill**: governs the user-facing warning, opt-out, and config
  instructions. It names both signals, the empty-value opt-out, and the config
  key.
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
- The `darkf-usage` skill tells users that `darkf start` and `darkf run` record
  the supervisor session, and documents the empty-value opt-out. This idea
  adds the OpenCode signal and the config opt-out, so that text must name both.
- `self-update` owns the user config file and its XDG path (`self-update`
  REQ-2, D-6). This idea adds one key to the same file.

## Platform principles

- Core owns one harness-neutral signal table. Each row names one env var and
  one harness. Adding a harness adds one row.
- A set empty value is a hard opt-out and stops detection. An unset variable
  falls through to the next row.
- `recordSupervisorSession: false` in the user config disables detection for
  every run. A missing or corrupt config reads as the default and never fails
  a run.
- The `darkf-usage` skill governs the user-facing warning and opt-out text.
  It names both signals, the empty-value opt-out, and the config key.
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
- D-7: An explicitly set empty env value stops detection and records no
  supervisor fields, even if another signal is set. Reason: the documented
  opt-out command must hold in nested sessions. The `darkf-usage` skill owns
  the warning and opt-out text.
- D-8: The user config key `recordSupervisorSession: false` always omits both
  fields. Absent or `true` keeps env detection. The key is opt-out only and
  shares the existing `~/.config/darkf/config.json` file. Reason: one switch
  for users who never want a run tied to their session.

## Open questions

- OQ-1: What is the OpenCode version floor for `OPENCODE_SESSION_ID`? The
  `verify-opencode-session-env` ticket found `v1.18.35` lacks the variable and
  current `v2.4.5` has it. Recommended answer: record the env var when present
  and add no version check, because a missing signal already leaves the fields
  absent.
