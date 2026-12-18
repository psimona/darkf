---
status: approved
related: []
---

# PRD: Daemon hook: the daemon start, the reporting block, and the update

## Context

`darkf status` shows only the local run state. Nothing starts the daemon. No reporting state reaches the user. The `darkf-daemon` package is private and not ready, so no one can build this feature or check it against it.

This feature starts the daemon from 4 commands. It adds a reporting block to `darkf status`. It keeps the daemon current. It tests all of this offline against a mock daemon process.

## Goals

- `darkf status` prints the reporting block: the login, the daemon, and the state of each run.
- `darkf run`, `darkf start`, `darkf login`, and `darkf status` start the daemon when a login exists.
- After any of the 4 commands, the user runs the newest `1.x` daemon.

## Non-goals

- NG-1: The internals of the daemon: the watcher, the fold, and the send chain. `darkf-daemon` `tracking` owns them.
- NG-2: The login, logout, and token semantics. backplane-connection owns them.
- NG-3: The upload control operations on the socket. `upload` owns them.
- NG-4: The OS supervisor of the daemon: boot start and crash restart.
- NG-5: The release gate on a fresh daemon version.
- NG-6: Changes to `darkf monitor`. It stays a local viewer.
- NG-7: The version compare and replace between two daemons. The daemon logic owns it. This feature only spawns and never checks a running daemon.

## Requirements

### Start the daemon

- REQ-1 (Must): When a user runs `darkf run`, `darkf start`, `darkf login`, or `darkf status` and a login exists, the system shall start the daemon and hand over the project root. The spawn leaves the process group of the command, so the daemon survives the end of the command, Ctrl-C, and the close of the terminal. Check: the second `darkf status` shows `daemon: running pid <pid>`.
- REQ-2 (Must): The system shall spawn the newest known `1.x` daemon that the darkf version accepts, from the version cache. Check: one `darkf status` leaves one daemon process running, and its pid matches the pid in the block.

### Report the state

- REQ-3 (Must): When a user runs `darkf status`, the system shall print `reporting: unknown (starting)` when the daemon does not answer. Check: with the daemon stopped, `darkf status` adds at most 2 seconds and prints `reporting: unknown (starting)`.
- REQ-4 (Must): When a user runs `darkf status`, the system shall print the reporting block with a login line, a daemon line, and one line for each run. Check: a run that ended shows `<id>: reporting: complete`. A project with no login shows `login: none`.

### Verify offline

- REQ-5 (Must): The checks of REQ-1 to REQ-4 shall pass offline against a mock daemon process. Check: the test suite passes offline, and no `darkf-daemon` download appears.

## NFRs

- NFR-1 (Must): The status query shall end within 2 seconds, so `darkf status` adds at most 2 seconds when the daemon does not answer.

## Decisions, assumptions, open questions

- D-1: No other command starts the daemon.
- D-2: A second start never leaves two daemons running.
- D-3: The tests use a mock process. It speaks the line protocol of the `tracking` spec and answers `status`.
- D-4: The product has no switch that a user can set to start a mock daemon.
- D-5: With no stored login and no login from the environment, the block prints `login: none` and starts nothing.
- D-6: A login from the environment joins on the daemon. The CLI starts the daemon when the environment supplies an address and a token.
- D-7: The CLI reads no daemon file. The socket reply is the only source of the daemon state. The CLI never learns the version of a running daemon. The version compare and replace live in the daemon (NG-7).
- D-8: The block adds to the output. It keeps the local output and the exit code the same.
- D-9: `darkf status` waits up to 2 seconds for the daemon reply (REQ-3, NFR-1). The other 3 commands never wait on reporting. A missing or slow daemon leaves them unchanged.
- D-10: The block shows no token.
- D-11: One daemon runs for each user.
- D-12: `_built/detached-run-monitor` owns the local output of `darkf status`. This feature keeps that output.
- D-13: The `tracking` spec owns the socket, the request, and the reply. This feature calls that behavior.
- D-14: The backplane-connection spec owns the login status summary. This feature calls that behavior.
- D-15: The spawn is detached, as the detached worker of `darkf start` is (`darkf/src/cli/index.ts`): a new process group, all stdio discarded, and an unref, so the CLI exits at once and holds no child handle (REQ-1).
- OQ-1: How does the test give the spawn seam? Answer A: an environment variable. Answer B: a dependency that the CLI test supplies. Advice: B, so no production variable exists.
- OQ-2: How does the test set the login store? Answer A: a temporary HOME. Answer B: a test seam. Advice: A, through the existing XDG code.

## Changelog

- 2026-12-18: Draft from the approved idea.
- 2026-12-18: Review pass 1 (FAIL). Locked two decisions. `darkf status` waits up to 2 seconds (D-9). The CLI always starts the newest known `1.x`. The new daemon replaces an old live daemon or exits (REQ-2, REQ-6, D-7).
- 2026-12-18: Review pass 2 (PASS).
- 2026-12-18: Moved the version compare and replace to the daemon logic (NG-7, D-7, REQ-5). Added the spawn detail (REQ-1, D-15).
