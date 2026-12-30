# Changelog

## 0.14.0

### Added

- Supervisor session recording. `workflow-start` carries
  `supervisorSessionId` and `supervisorHarness` when recording is enabled.
  Detection reads `CLAUDE_CODE_SESSION_ID` (`claude-code`) and
  `OPENCODE_SESSION_ID` (`opencode`); the first non-empty value wins.
- Recording is opt-in. Set `{"recordSupervisorSession": true}` in
  `~/.config/darkf/config.json` (`XDG_CONFIG_HOME` respected). Absent,
  `false`, or corrupt config leaves both fields out.
- `RunDigest` exposes both supervisor fields, and `darkf report` prints one
  `supervisor: <harness> <id>` line after `run:` when present.

### Fixed

- `repositoryRemote` in `workflow-start` records the remote of the root git
  repository of the run's working directory, not the workflow source
  repository.
- The OpenCode plugin statusline dismiss button has a wider click target.

### Docs

- The `darkf-usage` skill no longer carries supervisor recording guidance.

## 0.13.0

### Breaking: the path model

- One module owns every path, with five public names: `cwd`, `gitRoot`,
  `darkfRoot`, `workflowDir`, and `runDir`. Run storage stays at the main
  repository root when a run starts from a linked worktree.
- The journal format is now `formatVersion` 2. `parseJournal` rejects other
  versions with `UnsupportedJournalVersionError`; runs recorded by 0.12.0
  cannot be read.
- The journal moves to `record/journal.jsonl`, and handoff and artifact files
  sit under `record/`. The workflow working folder is renamed from
  `workspace/` to `scratch/`.
- Old-shape registry entries are skipped, not migrated.
- `DispatchInfo.runDir` is required. Scripts and runners use it instead of
  `storageRoot`.
- `journalFile` and `taskListFile` are public exports. The package `exports`
  map limits public deep imports to the supported paths.

### Added

- Backplane login and reporting daemon. `darkf login <address>` and
  `darkf logout` manage the login. `darkf run`, `darkf start`, `darkf login`,
  `darkf logout`, and `darkf status` start the latest `darkf-daemon` from the
  backplane registry at `<address>/npm`. `darkf status` adds a reporting
  block. The backplane token is removed from workflow, agent, and script
  environments.
- `node-nudge` records carry the nudge text, and `darkf` warns when it skips
  an old registry entry.
- Usage-limit waits record the harness detail.
- OpenCode plugin (unreleased): run overview and detail views, keyboard
  navigation, current-run overlay, workflow catalog, tile picker, herdr
  statusline reporter, and ended-run status.

### Fixed

- Usage sums across inline nudges within one attempt.
- OpenCode reasoning tokens are logged separately from output tokens.
- The dev-loop bootstraps dependencies and formats generated files in Begin,
  routes unrepaired merges to Feedback, lands branches by fast-forward when a
  linked worktree holds master, and archives the spec on Finish.
- OpenCode plugin labels, workflow card metadata, and ended-run
  duration/title display are corrected.
- Package metadata ships `LICENSE`, and the npm tarball excludes local
  `.darkf` run directories.

### Docs

- Reference pages and guides match the current core types, failure modes,
  journal path, and CLI behavior.
- The `darkf-usage` skill documents `--help`, bare `darkf`, and the status
  exit codes.

## 0.12.0

### Added

- Agent attempts record telemetry. The `node-started` record carries the
  dispatch's effective model: the state's `agent.model` pin, else the
  workflow default. Script dispatches carry none, and a nudge opens no
  visit, so it adds no second record.
- The journal digest names how the run ended and when it began.
  `runStartedAt` carries the `workflow-start` tick, the anchor for a live
  run's total elapsed. `outcome` carries the `run-end` grade: `succeeded`,
  `failed` or `crashed`. A failed exit carries no crash record, so the
  outcome is the one fact that proves it.
- The dev-loop lands branches whose master moved. A merge-repair agent
  rebases the feature branch and repairs the conflicts. Its output
  narrows to a `repaired` flag and a summary, so a giving-up verdict
  reaches the human instead of a silent lane swap.

### Fixed

- The dev-loop takes the feature slug from the run start message.
  `begin`, `finish` and the workflow routes read one source, so the
  branch name, the registry entry and the run folder agree.

### Docs

- The quickstart leads with the problem space. The old page becomes the
  how-a-run-works guide, and the workflow-writing skill matches it.

## 0.11.0

### Breaking: the journal is the authoritative record of a run

The run folder changes shape, with no migration. `.darkf/` holds only
`registry/<runId>.json` and `run/<runId>/`. A run directory holds only
`process/` (`pid`, `log`), `record/` (`journal.jsonl`, `handoff/`,
`artifacts/`) and `workspace/`. The journal is a typed timeline index: every
line carries a `type` from the closed `RecordType` registry and a tick, and
every detail sits in a file that the journal names. Node output no longer
sits inline. `process/pid` replaces the `ready` file, and `process/log`
replaces `worker.log`. Usage moved from the `usage/` rows into `agent-usage`
records. A run recorded with darkf 0.10.0 cannot be read by this release.

### Added

- The kit entry exports the journal API: the record types, `parseJournal`,
  `foldRun` and `renderShape`. A consumer folds a run folder and renders its
  flow diagram from the `workflow-start` record alone, with no `workflow.ts`
  and no registry entry.

## 0.10.0

### Added

- `darkf --help`, `darkf -h`, and `darkf help` list every command.
  `darkf help <command>` and `darkf <command> --help` print the usage of one
  command without running it. Help runs offline and writes no state.
- `darkf changelog` prints the newest section of the installed release's
  changelog, and the update notice points at it, so the notice answers "what
  changed", not just "there is more".
- `darkf doctor` reports version skew: the running engine against the
  `@psimona/darkf` version this repository resolves (offline, from the
  recorded newest published version). A minor-version drift fails the check,
  since the workflow code imports the project copy while the engine
  executes it.
- Runs record the engine version on the registry entry. `darkf status` and
  `darkf report` print it, so a postmortem knows which engine executed a run.

### Changed

- `darkf <dir>` no longer runs a workflow. Use `darkf run <dir>`. A word that
  is not a command prints an error that names the `darkf run` form and exits 2.
  A bare `darkf` still runs the workflow in the current directory.
- The startup update check runs on every invocation by default, instead of
  once per 24 hours. A release lands, and the very next darkf command knows
  about it. Hosts that must not pay a registry request per command set
  `{"checkIntervalHours": 24}` in `~/.config/darkf/config.json`, which
  restores the old cadence. The notice still prints from the recorded state
  with no registry request.

### Fixed

- The engine recognizes an `AgentFailure` from any copy of the package. A
  workflow that resolves its own install of `@psimona/darkf` (a start through
  `bun x`, or a project with its own `node_modules`) throws a class that the
  engine's `instanceof` check did not match. The failure was recorded as a
  plain `runner-error`, which dropped its crash reason and session id, so
  nudges and usage-limit waits did not run. `AgentFailure` now carries a
  shared brand, and the new `isAgentFailure` function tests it. A runner from
  an earlier release is still recognized by its class name. A workflow outside
  the package that needs nudges or usage-limit waits should run on this
  release or a later one.
- An argument that starts with `-` is no longer read as a workflow name.
  `darkf --nope` prints `unknown option '--nope'` and exits 2, where it used to
  print `no workflow for '--nope'`.

## 0.9.0

### Breaking: every agent state needs an `outputType`

An agent state with no `outputType` now fails `darkf validate` and `run()` with
`missing-output-type`, before any dispatch. The check also fails an
`outputType` that has no `safeParse` function. Script states are unchanged.
Declare the shape of the handoff output on each agent state, for example with
`zodOutputType(schema)`. A shape mismatch then becomes a same-session
correction instead of a full re-dispatch. The bundled `darkf-writing-workflows`
skill no longer teaches scanning candidate claim shapes; run `darkf setup` to
update an installed copy.

## 0.8.2

### Fixed

- The opencode runner reads opencode's `step_finish` events (the outer event type
  uses an underscore), so session ids and finish reasons are captured again. It
  also reads provider `error` events from stdout: a crash now carries the
  provider's message (for example `provider.auth (401): This API key has
  expired.`) instead of an empty reason, and quota or rate-limit errors
  (`provider.quota`, `provider.rate-limit`, `provider.go-limit`,
  `provider.chatgpt-limit`, `provider.chatgpt-workspace-limit`,
  `provider.budget-limit`) now start the usage-limit wait. Auth, routing and
  free-tier errors stay plain crashes.

## 0.8.1

### Changed

- The bundled `darkf-usage` skill warns that `darkf start` and `darkf run` record
  the calling session as the supervisor, and shows how to keep it out. Run
  `darkf setup` to update an installed copy.

## 0.8.0

### Breaking: every agent state needs a model

An agent state with no effective `model` now fails `darkf validate` and
`run()` with `missing-model`, before any dispatch. This applies to every agent
runner, custom runners included. `claudeCodeRunner` also rejects a dispatch
with no model instead of using the CLI's default.

Workflows that already pin a model on every agent state run unchanged.

**Fix:** pin a default on the workflow, or a model on the state:

```ts
export const workflow: WorkflowDef = {
  initial: "plan",
  agent: { model: "claude-sonnet-5-5" }, // default for states with no `runner`
  states: {
    // ...
  },
};
```

A state that sets `runner` does not receive the workflow's `agent` bag. Give it
its own `agent: { model }`.

### Breaking: `validateWorkflow` takes the workflow

The second argument is now the `WorkflowDef`, not its `initial` id:
`validateWorkflow(registry, workflow, runners?)`. It reads both `initial` and
the default `agent` bag from it.

### Added

- Agent states can select a harness with `runner`, a key into the workflow's
  `agentRunners` export. `run()` accepts `agentRunners`.
- `WorkflowDef.agent` sets a default `agent` bag for states on the default
  runner. A state's own keys replace the default's.
- An unknown runner name, or a state with no runner and no default
  `agentRunner`, fails `darkf validate` and run start.
- The journal's `running` status records `runner` and `runnerKind`, and
  `darkf report` prints them.
- `darkf validate` warns about a model its runner does not recognize, without
  changing the exit code. A custom runner can opt in with
  `AgentRunner.checkModels`.
