---
status: approved
research: false
appetite: medium
---

# Daemon hook: the daemon start, the reporting block, and the update

## Problem

`darkf status` shows only the local run state. Nothing starts the daemon, and
no reporting state reaches the user. The `darkf-daemon` package is private and
not ready, so nobody can build or check the handover against it.

## Goals

- G-1: `darkf status` prints the reporting block: the login, the daemon, and
  the state of each run.
- G-2: `darkf run`, `darkf start`, `darkf login`, and `darkf status` start the
  daemon when a login exists.
- G-3: The daemon stays current. The newest `1.x` starts, and a newer starter
  replaces an older daemon.
- G-4: The test suite runs the CLI against a mock daemon process, offline.

## Core elements

- E-1: The start and the root handover from the four commands.
  - Confirmed by: the second `darkf status` shows `daemon: running pid <pid>`.
- E-2: One status query with a 2-second budget.
  - Confirmed by: with the mock stopped, `darkf status` returns in about two
    seconds and prints `reporting: unknown (starting)`.
- E-3: The reporting block, with the login line, the daemon line, and one line
    per run.
  - Confirmed by: a finished run shows `<id>: reporting: complete`. A project
    with no login shows `login: none`.
- E-4: The newest `1.x` starts, and a newer starter replaces an older daemon.
  - Confirmed by: one `darkf status` leaves one daemon process running, and its
    pid matches the one in the block.
- E-5: The mock daemon and the spawn seam.
  - Confirmed by: the test suite passes offline, and no `darkf-daemon`
    download appears.

## Non-goals

- The internals of the daemon: the watcher, the fold, and the send chain.
  `darkf-daemon` `tracking` owns them.
- The login, logout, and token semantics. backplane-connection owns them.
- The upload control ops on the socket. `upload` owns them.
- The OS supervisor of the daemon: boot start and crash restart.
- The release gate on a fresh daemon version.
- `darkf monitor`: it stays a local viewer.

## Existing behavior

- `_built/detached-run-monitor` owns the local output of `darkf status`.
- `tracking` REQ-16 and REQ-17 own the socket, the request, and the reply.
- backplane-connection REQ-12 owns the login status summary.

## Platform principles

- The CLI reads no daemon file. The socket reply is the only source of the
  daemon state.
- The block is additive. It changes neither the local output nor the exit code.
- No command waits on reporting. A missing or slow daemon leaves the command
  unchanged.

- The block shows no token.
- One daemon runs for each user.

## Decisions

- D-1: The four commands share one start helper. No other command starts the
  daemon.
- D-2: The CLI never probes for a running daemon. It spawns at every host
  command and lets the daemon lock settle a duplicate.
- D-3: The tests use a mock process. It speaks the line protocol of `tracking`
  REQ-16 and answers `status`.
- D-4: The mock arrives through a test seam, not a production switch.
- D-5: With no stored login and no login from the environment, the block prints
  `login: none` and starts nothing.
- D-6: A login from the environment joins on the daemon. The CLI starts the
  daemon when the environment supplies an address and a token.

## Open questions

- OQ-1: The spawn seam: an environment variable, or a dependency given by the
  test in the CLI test. Recommended: the dependency, so no production variable
  exists.
- OQ-2: The login store in tests: a temporary HOME, or a test seam.
  Recommended: a temporary HOME through the existing XDG logic.
