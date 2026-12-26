---
status: draft
appetite: medium
---

# Run discovery across projects and supervisor sessions

## Problem

An OpenCode session can launch a darkf run in a different directory. The
benchmark run `3274e2ef-...` was launched from session `ses_d71e...` in
`unified-prd-design`, but its registry entry lives under
`/tmp/opencode/bench-adv-ana-4-v3/.darkf/registry`. The plugin reads
only the registry of the directory where the TUI opened, so the controlling
session does not see the run.

A second gap makes the run hard to trace. The registry entry and journal do
not record the OpenCode supervisor session, because the supervisor signal
table knows only Claude Code. The plugin also knows the supervisor only in
memory, and only while the run is live.

## Goals

- G-1: A session sees the darkf runs it launched, in any directory, while
  they run and after they finish.
- G-2: Each run has durable supervisor session and harness fields in core
  darkf, independent of the plugin's lifetime.
- G-3: Core darkf owns one per-user entrypoint that lists every launch, for
  the plugin and other consumers.
- G-4: Plugin membership uses static project-root rules. Activity only
  affects order and markers, never whether a run appears.
- G-5: Missing sessions, directories, or index lines degrade to a smaller
  view. They never break the plugin.

## Core elements

- E-1: Core darkf records `OPENCODE_SESSION_ID` as harness `opencode` beside
  the Claude Code signal. `darkf start` and `darkf run` write the supervisor
  session id and harness into the registry entry. The journal `workflow-start`
  fields belong to `supervisor-session`.
  - Confirmed by: start a run from an OpenCode shell, then show the same
    session id and `opencode` in the registry entry, and in the first journal
    record from `supervisor-session`.
- E-2: Core darkf owns a per-user append-only JSONL launch index. Each
  launch appends one immutable line with schema version, run id, root dir,
  workflow dir, start time, supervisor session id, and supervisor harness.
  The index carries no status, outcome, or lifecycle lines.
  - Confirmed by: after two launches the index has two new lines, and each
    line names one run.
- E-3: The journal and project registry stay the source of truth for run
  state. A launch index line is a pointer only. Readers use its root dir to
  find the journal and registry entry.
  - Confirmed by: remove a launch index line for a finished run, and the
    project view still shows that run from its registry entry.
- E-4: The OpenCode plugin reads the current project registry and the
  per-user launch index. It removes duplicates by run id.
  - Confirmed by: open the plugin in the controlling session while the
    benchmark run is live, and the run appears once.
- E-5: Plugin membership is static. A run belongs to a project when the
  project root of its root dir matches the current project root, or when
  the project root of its supervisor session matches the current project
  root. A separate filter narrows the list to the current session id.
  - Confirmed by: finish the benchmark run and reopen the plugin. It still
    appears in the controlling project and does not appear in an unrelated
    project.
- E-6: Project root means the nearest ancestor with `.git`, through the
  shared core `projectRoot()` function. This keeps separate worktrees
  separate. The plugin resolves the supervisor session's directory through
  OpenCode session data, computes the root once per distinct supervisor
  session, and caches it.
  - Confirmed by: a run launched from a session in worktree A appears in
    worktree A, not in worktree B of the same repository.
- E-7: A session or directory that cannot be resolved leaves the run
  matched only by its own root dir. A missing root dir shows the run as
  unavailable or hides it, without an error.
  - Confirmed by: delete a run's directory after launch, and the plugin
    still opens without crashing or a stuck spinner.
- E-8: Core keeps the index as plain files. SQLite is not part of core.
  A consumer that needs indexed queries or shared state can build its own
  cache from the index.
  - Confirmed by: `head` or `jq` reads the launch index with no darkf
    process running.

## Interaction and reporting surfaces

- **Core CLI (`darkf start`, `darkf run`)**: launches a run as today and
  adds the supervisor fields and launch index line. Output and exit codes
  do not change.
- **Journal**: the `workflow-start` record names the supervisor session and
  harness. Journal readers and reports can show the supervisor without the
  plugin.
- **Registry entry**: carries the same supervisor session and harness
  fields.
- **Per-user launch index**: an append-only file read by the plugin and
  other consumers. It is the machine-wide discovery entrypoint.
- **Plugin runs tab**: lists runs that match the static project rule. It
  shows the existing active marker, date, title, and search box. A session
  filter can narrow the view to the current session id.
- **Plugin band and notifications**: reports active runs. Auto-open and
  notification rules for runs from other sessions are an open question.

## Non-goals

- Resume or line questions. Every launch uses a new run id, and a workflow
  owns recovery and retry. A future core resume feature can extend the
  index additively.
- A daemon, upload, or sync implementation. `daemon-hook` and
  `registry-mirror` own those areas.
- A SQLite database, query engine, or cache in core.
- Controlling, killing, or restarting runs from the plugin.
- Pruning or retention of index lines and run directories in the first
  slice.
- Cross-machine discovery or a backup of `.darkf/`.

## Existing behavior

- `detached-run-monitor` owns `darkf start`, `status`, `monitor`, and the
  per-project registry. This idea adds cross-project discovery and
  supervisor fields.
- `registry-lifecycle` owns the registry entry lifecycle and readiness.
  This idea adds supervisor fields and a separate launch index.
- `supervisor-session` owns `workflow-start` recording of the supervisor
  session id and harness. This idea reuses the same signal table for the
  registry entry.
- `journal` owns journal records and format versions. This idea adds the
  supervisor fields to the `workflow-start` record.
- `opencode-search-candidates` owns the full-history runs picker and its
  active-first sort. This idea changes the membership source to the
  project and launch index.
- `opencode-overlay-tabs` owns the runs tab and its detail view. This idea
  extends its data source and filter.
- `daemon-hook` PRD hands run roots to the daemon and calls a machine-wide
  sweep a cut-line. This idea gives the daemon a shared entrypoint to read.
- `registry-mirror` covers durable storage outside the repo. This idea is a
  discovery pointer, not a backup or mirror.

## Platform principles

- Files are the interface. The launch index is plain, append-only JSONL.
- Core owns the index path, record shape, and `projectRoot()`. No caller
  builds these paths by hand.
- The journal stays the truth for run state. The index holds launch
  pointers only.
- Supervisor tracking stays harness-neutral in core. Harness-specific
  session lookup stays in the harness's plugin.
- Every optional signal degrades to a smaller view. No missing field stops
  a run or crashes a reader.
- The plugin stays observational. It informs the supervisor and does not
  control runs or take over another session's panel.

## Decisions

- D-1: Supervisor tracking is a core darkf feature. Record the supervisor
  session id and harness in the registry entry and the journal start
  record. Reason: durable records outlive the plugin and work for every
  reader.
- D-2: Core owns one per-user append-only JSONL launch index with one
  immutable line per launch. Status and outcome stay in the journal and
  registry. Reason: one shared discovery entrypoint for the plugin and the
  daemon, with simple crash-safe appends.
- D-3: Core records only the supervisor session id and harness. The shell
  environment provides `OPENCODE_SESSION_ID`, not the supervisor session's
  own directory. The plugin resolves that directory through OpenCode.
- D-4: The plugin reads the current project registry and the launch index,
  then removes duplicates by run id.
- D-5: Membership is static by project root. A run matches when its own
  root or its supervisor's project root equals the current project root.
  Activity affects only order and markers.
- D-6: Project root uses the shared darkf `projectRoot()` rule: the nearest
  ancestor with `.git`, so worktrees stay separate. OpenCode's project id
  is not used because it groups all worktrees of a repository.
- D-7: Supervisor project roots are resolved lazily, only for distinct
  supervisor session ids in the index, and cached. A missing session or
  directory falls back to matching by the run's own root dir.
- D-8: Core stays on plain JSONL. SQLite is deferred until a consumer needs
  indexed queries or shared mutable state. Such a consumer can keep a
  private cache.
- D-9: This idea has no resume fields or resume semantics. A later core
  resume feature can add fields without breaking the format.

## Open questions

- OQ-1: What is the exact index path and name? Recommended answer:
  `~/.local/state/darkf/runs-index.jsonl`, with the path helper exported
  from core. The name says "runs" because a darkf dispatch is a node-level
  event. `darkf` means the tool, not node dispatch.
- OQ-2: Should a run from another session or project auto-open the plugin?
  Recommended answer: auto-open only in the controlling session. Other
  sessions get a quiet band line or toast and never lose their panel.
- OQ-3: Should index lines or run directories be pruned automatically?
  Recommended answer: not in the first slice. Keep lines immutable, hide or
  mark a missing root dir as unavailable, and add a prune command later.
- OQ-4: Should the daemon read the launch index instead of receiving roots
  from the CLI handover? Recommended answer: yes. Core owns discovery, and
  the daemon reads the same index as the plugin. Update the `daemon-hook`
  PRD cut-line when that work starts.
