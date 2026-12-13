---
status: approved
related: [tracking, backplane-connection, _built/detached-run-monitor]
---

# PRD: Daemon hook, the daemon start and the reporting block

## Problem

`darkf status` shows only the local run state. Nothing starts the daemon, and
no reporting state reaches the user. The `darkf-daemon` package is private and
not ready. Nobody can build or check the report flow against it.

## Goal

Four commands start the daemon. `darkf status` prints the reporting block. The
daemon stays current. Tests use a mock daemon process, with no package and no
network.

## Scope

- In: the start of the daemon from `darkf run`, `darkf start`, `darkf login`,
  and `darkf status`, the run root, one status query, the reporting block, the
  newest `1.x` and the stop of a daemon with a lower version, and a mock daemon
  process for tests.
- Out: the internals of the daemon, the connection, the upload, the OS
  supervisor, and the release gate.

## Non-goals

- NG-1: The internals of the daemon: the watcher, the fold, and the send chain.
  `tracking` owns them.
- NG-2: The login, logout, and token semantics. backplane-connection owns them.
- NG-3: The upload control operations on the socket. `upload` owns them.
- NG-4: The OS supervisor of the daemon: boot start and crash restart.
- NG-5: The release gate on a fresh daemon version.
- NG-6: `darkf monitor`. It starts no daemon and prints no block.

## Requirements

### Handover

- REQ-1 (Must): When `darkf run` or `darkf start` starts a run while a login
  exists, or the environment supplies one (D-6), the system shall start the
  daemon detached in the background and shall not wait for it. The command
  completes as usual whether or not the daemon starts.
- REQ-2 (Must): The start shall pass the run root of the project as
  `--root <path>`. The root is the nearest parent directory of the command that
  holds `.git`. The `.darkf` folder is in that directory
  (`darkf/src/kit/registry.ts`, `darkf/src/core/run-paths.ts`). The daemon
  learns runs only from the roots it receives.
- REQ-3 (Must): While no stored login exists and the environment supplies none,
  the system shall start no daemon and send nothing. The block states
  `login: none` and `reporting: unknown (no login)`.
- REQ-4 (Must): The start shall spawn `bun x darkf-daemon@<version>`, where the
  version is the one REQ-12 resolves. With no resolved version it spawns
  `bun x darkf-daemon@1`. Where the package or the registry does not exist, the
  run stays unchanged, and the next `darkf status` states the reason (REQ-10).
- REQ-5 (Must): `darkf login` shall start the daemon after it writes the login.
  `darkf logout` shall remove the login and end the daemon.
- REQ-6 (Must): On `darkf status`, while a login exists, the system shall start
  the daemon in the background, pass the root of REQ-2, and send one status
  query with the run ids of the project. The start shall not wait for
  readiness. The query shall carry a 2-second budget.

### The reporting block

- REQ-7 (Must): On `darkf status`, the system shall print a reporting block
  after the local output, on every exit path. The block names the login, the
  daemon, and every run of the project.
- REQ-8 (Must): The block takes the login line from the stored login and the
  daemon and run lines from the one reply. The CLI shall read no daemon file.
  It shall add nothing of its own: the reply gives the run states, and the
  block prints them (D-4).
- REQ-9 (Must): The block shall use only this text:
  - `login: active at <address>`, or `login: none`.
  - `daemon: running pid <pid>`, `daemon: starting`, or
    `daemon: not running (<reason>)`.
  - `reporting: unknown (<reason>)`, when no run state is available.
  - One line per run, that starts with its id: `<id>: reporting: not started`,
    `<id>: reporting: waiting (<acked> of <total> entries)`,
    `<id>: reporting: complete`, or `<id>: reporting: stopped (<reason>)`.
- REQ-10 (Must): The reasons shall be `no login`, `starting`, `spawn failed`,
  `no socket`, and `bad reply`. `starting` applies when the socket answers
  nothing within the budget. `spawn failed` applies when the spawn reports a
  failure at once. `bad reply` applies to a reply that the CLI cannot read and
  to an unknown protocol version.
- REQ-11 (Must): The block shall show no token. It shall not change the local
  output or the exit code of the command (D-5).

### Versions

- REQ-12 (Must): The start shall read the version cache and shall not wait on the
  registry. At most once a day, the system shall refresh the cache in the
  background. The spawn shall name the cached exact `1.x`, or `@1` when the
  cache is empty.
- REQ-13 (Must): When the registry does not answer, the refresh shall keep the
  last cached version.
- REQ-14 (Must): The system shall never spawn `@latest`.
- REQ-15 (Must): A new daemon that finds another daemon running compares
  versions. The one with the higher version shall serve. The other shall stop
  (D-14). The CLI shall not compare versions. It shall not stop a daemon for a
  version reason.

### Tests

- REQ-16 (Must): The test suite shall run against a mock daemon process that
  binds the socket, answers `status`, and records the request. The suite shall
  pass offline and shall download no `darkf-daemon` package (D-12).

## Constraints and at-risk NFRs

- CON-1: The mock speaks the line protocol of the `tracking` spec. The socket
  protocol belongs to the daemon spec.
- NFR-1 (Must): A run start shall not wait on the daemon hook. The version
  cache read, the registry refresh, and the spawn shall not delay `darkf run`
  or `darkf start` beyond their behavior today.

## Decisions and open questions

- D-1: `_built/detached-run-monitor` owns the local output of `darkf status`.
  This spec adds the block and does not restate that output.
- D-2: The `tracking` spec owns the socket, the request, the reply, and the run
  state names. This spec owns the block text. The tracking spec points here for
  the block.
- D-3: The backplane-connection spec owns the login status summary. The login
  line of the block follows it.
- D-4: The CLI reads no daemon file. The socket reply is the only source of the
  daemon state.
- D-5: The block is an addition. It does not change the local output or the
  exit code.
- D-6: A login from the environment joins on the daemon, because the connection
  store belongs to the daemon. The CLI starts the daemon when the environment
  supplies an address and a token.
- D-7: No command waits on reporting. A missing or slow daemon leaves the
  command unchanged.
- D-8: The block shows no token.
- D-9: One daemon runs for each user.
- D-10: The commands `darkf run`, `darkf start`, `darkf login`, and
  `darkf status` share one start helper. No other command starts the daemon.
- D-11: The CLI never checks for a running daemon. It starts one at every host
  command. The daemon lock stops a duplicate.
- D-12: The mock arrives through a test seam, not a production switch.
- D-13: With no stored login and no login from the environment, the block
  prints `login: none` and starts nothing.
- D-14: A starter with a higher version replaces a daemon with a lower version.
  The lock record carries the daemon version. A starter that finds a live
  process that holds the lock compares versions. A starter with a higher
  version sends SIGTERM and waits a short time for the lock. It loads the run
  roots of the old daemon and serves. A starter with an equal or lower version
  exits. A bare pid in the lock record counts as lower than any version. A
  process that ignores SIGTERM keeps the lock, and the starter exits. A change
  to a lower version needs a logout or a reboot. The daemon spec owns the lock
  record and the signal path.
- D-15: The block shows the stored login. The environment source shows in
  `darkf login`.
- A-1: A CLI command runs as the same operating system user as the daemon, so
  the 0600 socket answers it. A different user gets no reply, and the block
  shows the unknown state.
- A-2: The machine resolves `darkf-daemon` to the Gitea registry through its
  bun setup, and REQ-12 uses the same access as the install.
- A-3: The environment variable names for the login come from
  backplane-connection. This spec asks only whether the environment holds both.
- OQ-1: How does a test replace the spawn command? Answer A: a dependency given
  by the test in the CLI test. Answer B: an environment variable. Advice: A, so
  that no production variable exists.
- OQ-2: How does a test supply the login store? Answer A: a temporary HOME
  through the existing XDG rules. Answer B: a test seam. Advice: A, because it
  needs no new seam.

## Changelog

- 2026-12-11: Narrowed to the status path with a mock daemon.
- 2026-12-11: Review pass 3 (PASS). Deleted a duplicate requirement. Added
  `project` to the glossary.
- 2026-12-11: Widened to the full hook: the other three commands, the block
  text, the environment login, and the update. Tests keep the mock daemon.
- 2026-12-12: The version check moved off the run path. The start reads the
  cache and refreshes it in the background (REQ-12, REQ-13). Added NFR-1: a run
  start does not wait on the hook.
