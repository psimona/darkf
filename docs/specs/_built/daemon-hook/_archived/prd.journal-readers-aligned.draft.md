---
status: draft
related: [journal-readers, _built/detached-run-monitor]
---

# PRD: Daemon hook, the reader start and the reporting relay

> Aligned 2026-12-18 to the `journal-readers` contract. The outside
> program is "the reader"; this spec's reader is `darkf-daemon`. Three
> things changed: the CLI is silent when no reader is enabled, the CLI
> passes only the run root and the command, and the reader owns the
> reporting output — the CLI relays it. Two deviations from the
> contract are explicit: D-16 (status exit codes) and D-17 (one
> CLI-owned line on relay timeout).

## Problem

`darkf status` shows only the local run state. Nothing starts the
reader, and no reporting state reaches the user. The `darkf-daemon`
package is private and not ready. Nobody can build or check the report
flow against it.

## Goal

Four commands start the reader when it is enabled. `darkf status`
relays the reader's reporting lines. The reader stays current. Tests
use a mock reader process, with no package and no network.

## Scope

- In: the start of the reader from `darkf run`, `darkf start`,
  `darkf login`, and `darkf status`, the run root, the reporting relay
  on `status`, the newest `1.x` and the stop of a reader with a lower
  version, and a mock reader process for tests.
- Out: the internals of the reader, the connection, the upload, the
  OS supervisor, and the release gate.

## Non-goals

- NG-1: The internals of the reader: the watcher, the fold, and the
  send chain. The reader's own repository owns them.
- NG-2: The login store format and the token semantics. The reader's
  repository owns them; the CLI writes and removes the login as its
  contract requires.
- NG-3: The upload control operations on the socket. The reader's
  repository owns them.
- NG-4: The OS supervisor of the reader: boot start and crash restart.
- NG-5: The release gate on a fresh reader version.
- NG-6: `darkf monitor`. It starts no reader and relays nothing.
- NG-7: The reader's reporting output text. The CLI relays it and adds
  nothing (`journal-readers` NG-1).

## Contract (inherited from `journal-readers`)

- REQ-1 (Must): The CLI shall work the same with no reader enabled. No
  command shall fail, warn, or print because the reader is missing.
- REQ-2 (Must): When no login exists and the environment supplies none,
  the system shall start no reader and shall print nothing about
  reporting.
- REQ-3 (Must): When a login exists (or the environment supplies one,
  D-6) and `darkf run`, `darkf start`, `darkf login`, or `darkf status`
  runs, the system shall start the reader if it is not running and
  shall pass it the run root. `run` and `start` shall not wait for the
  reader.
- REQ-4 (Must): When the reader does not start or does not answer, the
  command shall continue and shall end with the same result and the
  same exit code.
- REQ-5 (Should): `darkf --help` shall list `login` and `logout` with
  the note that they need the reader.

## Handover

- REQ-6 (Must): The CLI shall host the command names `darkf login`,
  `darkf logout`, and `darkf status`. When the reader is not installed:
  `login` and `logout` shall each print one line that says so and exit
  non-zero (`journal-readers` REQ-5). `status` shall print nothing
  about the reader and shall keep its exit code (D-16).
- REQ-7 (Must): `darkf login` shall write the login and then start the
  reader. `darkf logout` shall remove the login and end the reader.
- REQ-8 (Must): The CLI shall pass nothing but the run root and the
  command that ran (`journal-readers` REQ-7). The root is the nearest
  parent directory of the command that holds `.git`
  (`darkf/src/kit/registry.ts`, `darkf/src/core/run-paths.ts`). Run
  ids, run states, and every other fact are the reader's business; the
  reader learns runs only from the roots it receives. The reader does
  not scan (`journal-readers` D-2).
- REQ-9 (Must): The start shall spawn `bun x darkf-daemon@<version>`,
  where the version is the one REQ-14 resolves. With no resolved
  version it spawns `bun x darkf-daemon@1`. Where the package or the
  registry does not exist, the run stays unchanged, and the next relay
  states the reason.
- REQ-10 (Must): A login from the environment joins on the reader
  (D-6). The CLI starts the reader when the environment supplies an
  address and a token.

## The reporting relay (status only, when enabled)

- REQ-11 (Must): On `darkf status`, while a login exists, the system
  shall start the reader in the background, pass the root of REQ-8,
  and relay the reader's reporting output: one `status` handover
  carrying the root and the command, with a 2-second budget. The start
  shall not wait for readiness. The relay shall add no lines of its
  own and shall show no token.
- REQ-12 (Must): The relay shall not change the local output or the
  exit code of the command (D-5).
- REQ-13 (Must): When the reader answers nothing within the budget,
  the system shall print exactly one line, `reporting: starting`, and
  stop (D-17). This is the only reporting line the CLI owns.

## Versions

- REQ-14 (Must): The start shall read the version cache and shall not
  wait on the registry. At most once a day, the system shall refresh
  the cache in the background. The spawn shall name the cached exact
  `1.x`, or `@1` when the cache is empty.
- REQ-15 (Must): When the registry does not answer, the refresh shall
  keep the last cached version.
- REQ-16 (Must): The system shall never spawn `@latest`.
- REQ-17 (Must): A new reader that finds another reader running
  compares versions. The one with the higher version shall serve. The
  other shall stop (D-14). The CLI shall not compare versions. It shall
  not stop a reader for a version reason.

## Tests

- REQ-18 (Must): The test suite shall run against a mock reader
  process that binds the socket, answers `status`, and records the
  request. The suite shall pass offline and shall download no
  `darkf-daemon` package (D-12).

## Constraints and at-risk NFRs

- CON-1: The mock speaks the reader's line protocol. The socket
  protocol belongs to the reader's repository.
- NFR-1 (Must): A run start shall not wait on the daemon hook. The
  version cache read, the registry refresh, and the spawn shall not
  delay `darkf run` or `darkf start` beyond their behavior today.

## Decisions and open questions

- D-1: `_built/detached-run-monitor` owns the local output of
  `darkf status`. This spec adds the relay and does not restate that
  output.
- D-2: The reader's repository owns the socket, the request, the
  reply, and the reporting text. This spec owns the start, the relay,
  and the budget.
- D-3: The login store format is the reader's contract. The CLI writes
  and removes the login and shows no token.
- D-4: The CLI reads no reader file. The relayed output is the only
  source of the reader state.
- D-5: The relay is an addition. It does not change the local output
  or the exit code.
- D-6: A login from the environment joins on the reader, because the
  connection store belongs to the reader. The CLI starts the reader
  when the environment supplies an address and a token.
- D-7: No command waits on reporting. A missing or slow reader leaves
  the command unchanged (`journal-readers` REQ-4).
- D-8: The relay shows no token.
- D-9: One reader runs for each user.
- D-10: The commands `darkf run`, `darkf start`, `darkf login`, and
  `darkf status` share one start helper. No other command starts the
  reader.
- D-11: The CLI never checks for a running reader. It starts one at
  every host command. The reader lock stops a duplicate.
- D-12: The mock arrives through a test seam, not a production switch.
- D-13: With no login and no environment login, the CLI starts nothing
  and prints nothing about reporting (was: a `login: none` block;
  replaced by `journal-readers` REQ-1 and REQ-2).
- D-14: A starter with a higher version replaces a reader with a lower
  version. The lock record carries the reader version. A starter that
  finds a live process that holds the lock compares versions. A starter
  with a higher version sends SIGTERM and waits a short time for the
  lock. It loads the run roots of the old reader and serves. A starter
  with an equal or lower version exits. A bare pid in the lock record
  counts as lower than any version. A process that ignores SIGTERM
  keeps the lock, and the starter exits. A change to a lower version
  needs a logout or a reboot. The reader's repository owns the lock
  record and the signal path.
- D-15: `darkf login` shows the stored login. The environment source
  shows there, not in the relay.
- D-16: Deviation from `journal-readers` REQ-5: `darkf status` keeps
  its exit code when the reader is missing, because
  `_built/detached-run-monitor` owns that exit code and callers react
  to it. The one-line-and-non-zero rule applies to `login` and
  `logout` only.
- D-17: Deviation from reader-owned output: on relay timeout the CLI
  prints exactly `reporting: starting`, so a hung reader is visible.
  Every other reporting line belongs to the reader.
- A-1: A CLI command runs as the same operating system user as the
  reader, so the 0600 socket answers it. A different user gets no
  reply, and the relay times out (REQ-13).
- A-2: The machine resolves `darkf-daemon` through its bun setup, and
  REQ-14 uses the same access as the install.
- A-3: The environment variable names for the login come from the
  reader's own contract. This spec asks only whether the environment
  holds both.
- OQ-1: How does a test replace the spawn command? Answer A: a
  dependency given by the test in the CLI test. Answer B: an
  environment variable. Advice: A, so that no production variable
  exists.
- OQ-2: How does a test supply the login store? Answer A: a temporary
  HOME through the existing XDG rules. Answer B: a test seam. Advice:
  A, because it needs no new seam.

## Changelog

- 2026-12-11: Narrowed to the status path with a mock daemon.
- 2026-12-11: Review pass 3 (PASS). Deleted a duplicate requirement.
  Added `project` to the glossary.
- 2026-12-11: Widened to the full hook: the other three commands, the
  block text, the environment login, and the update. Tests keep the
  mock daemon.
- 2026-12-12: The version check moved off the run path. The start
  reads the cache and refreshes it in the background (REQ-12, REQ-13).
  Added NFR-1: a run start does not wait on the hook.
- 2026-12-18: Aligned to `journal-readers`. Silence when no login
  (the `login: none` block is gone, D-13); the reporting block text
  moved to the reader — the CLI relays and owns only the
  `reporting: starting` timeout line (D-17); the status handover
  carries only the root and the command (REQ-8). Status back to draft
  for re-review.
