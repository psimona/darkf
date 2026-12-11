---
status: draft
---

# Daemon hook: darkf hands reporting over to the daemon — PRD

## Context

darkf stays open source and ships no daemon. Reporting is the job of
`darkf-daemon`, a private package from its own repository, started by darkf
(`tracking` D-2, D-8). Four commands host the handover as an optional teaser:
`darkf run`, `darkf start`, `darkf login`, and `darkf status`. Each starts the
daemon in the background when a login exists, hands over the run root, and
never waits for it (`tracking` REQ-10). On `darkf status`, a reporting block
prints after the command's own output: it asks the daemon over its local
socket and tells the truth about every run (`tracking` REQ-18, REQ-19, D-10).

The daemon side of every rule below already lives in `darkf-daemon` (`tracking`
REQ-11 to REQ-17). This spec owns the CLI half: when darkf starts the daemon,
what it hands over, and how it renders the block. It adds no behavior to the
daemon and restates none of its rules.

## Goals

One command line starts reporting. `darkf status` tells the truth about
reporting. No command ever waits on the daemon, and none fails because of it.

## Non-goals

- NG-1: The daemon's internals — the watcher, the fold, the send chain, the
  socket. `darkf-daemon` owns them (`tracking` REQ-11 to REQ-17).
- NG-2: Login, token, and logout semantics. `backplane-connection` owns them.
  This spec owns only the command surface darkf presents.
- NG-3: The socket protocol. `tracking` REQ-16 and D-10 own it.
- NG-4: The upload control ops on the socket. `upload` D-11 owns them.
- NG-5: `darkf monitor` stays a journal-local viewer. It starts no daemon and
  prints no reporting block.

## Requirements

### Handover

- REQ-1 (Must): When `darkf run` or `darkf start` launches a run while a login
  exists and no daemon holds the lock, the CLI shall start the daemon detached
  in the background and shall not wait for it (`tracking` REQ-10, REQ-19). The
  command completes as usual whether or not the daemon comes up.
- REQ-2 (Must): The start shall hand over the run root of the command's
  project as `--root <path>`; the daemon discovers runs from the journals
  under it (`tracking` REQ-10, D-1). The root is the nearest `.darkf` ancestor
  of the command, as the run registry defines it.
- REQ-3 (Must): With no stored login, no daemon starts and nothing is sent
  (`backplane-connection` CON-1, `tracking` REQ-15). The reporting block
  states `login: none` and `reporting: unknown (no login)`.
- REQ-4 (Must): The start shall spawn `bun x darkf-daemon@1`, pinned to the
  major (`tracking` D-2). Where the package or the registry is missing, the
  run stays unchanged and the block states the reason (`tracking` REQ-15).
- REQ-5 (Must): `darkf login` starts the daemon after it saves the login, so a
  later run start never waits on a package download (`tracking` D-2).

### The reporting block

- REQ-6 (Must): On `darkf status`, after its own output, the CLI shall print a
  reporting block with the login state (active at its address, or none), the
  daemon state (running with its pid, or not running), and the reporting state
  of each named run (`tracking` REQ-18). The block names the runs of the
  command's project.
- REQ-7 (Must): The block shall come from one query to the daemon socket. The
  CLI shall never read a daemon file (`tracking` D-10) and shall add no
  interpretation of its own: the reply's words are the block's words.
- REQ-8 (Must): The query shall carry a 2-second budget. When no socket
  answers in time, the block shall print `daemon: starting` and
  `reporting: unknown (starting)` (`tracking` REQ-19).
- REQ-9 (Must): When the daemon answers with a version reply, the block shall
  print `reporting: unknown` (`tracking`, version seams).
- REQ-10 (Must): The block shall show no token and shall not change the exit
  code of the command (`tracking` REQ-18).

### Login and logout

- REQ-11 (Must): `darkf login` and `darkf logout` shall hand over to the
  daemon binary; the checks, the storage, and the semantics are
  `backplane-connection`'s (D-8). `darkf login <address> --token <join-token>`
  exchanges, saves, and starts the daemon; a naked `darkf login` shows the
  connection status summary (`backplane-connection` REQ-12). The address-only
  login of `backplane-connection` REQ-21 is the first login darkf can present.

## Cut-lines

- The OS supervisor of the daemon (boot start, crash restart): a follow-up
  setting, owned with the supervisor cut-lines of `tracking` and `upload`.
- The machine-wide sweep: the daemon learns runs only from roots that darkf
  hands over (`tracking` cut-line).
- `darkf monitor`: stays journal-local (NG-5).
- The browser login flow: `login-web` owns it, in the daemon repository.
- The web pages the daemon serves: the backplane owns them.

## Decisions, assumptions, open questions

- D-1: darkf hosts the four commands and hands the work over to the daemon;
  the daemon repository owns the connection, the sender, and the socket
  (`tracking` D-8). This closes `backplane-connection` OQ-1.
- D-2: The spawn is `bun x darkf-daemon@1`, pinned to the major, detached, and
  never awaited. Login pre-warms the package (`tracking` D-2).
- D-3: The block renders the socket reply verbatim. The CLI derives nothing:
  one source of truth answers every question about reporting (D-10).
- D-4: The reporting block is additive. `darkf status` keeps its local
  journal-based run status (`_built/detached-run-monitor`), and the block
  prints after it. A machine without a login shows the same local output as
  today.
- D-5: The handshake lives in exactly four commands: `run`, `start`, `login`,
  `status`. Every other command stays daemon-free.
- D-6: The login and logout commands are thin handovers to
  `darkf-daemon login` and `darkf-daemon logout`; the daemon repository ships
  their implementation with its connection milestone (CONN-1 there). Until it
  ships, `darkf login` states that reporting setup is not available yet.
- A-1: A CLI command runs as the same operating system user as the daemon, so
  the 0600 socket answers it (`tracking` REQ-17). A different user gets no
  reply, and the block shows the unknown state.
- OQ-1: The command surface of the browser login (`darkf login --web` versus a
  naked `darkf login`) is owned by `login-web` OQ-1 in the daemon repository.
  This spec follows whatever that locks.

## Changelog

- 2026-12-11: New draft, split by repository. The block's behavior lives in
  `darkf-daemon` `tracking` REQ-18 and REQ-19; this spec owns the CLI surface:
  the handshake on four commands, the run-root handover, the block rendering,
  and the login/logout forwarding. References `tracking` D-8 and D-10 and
  closes `backplane-connection` OQ-1 by D-1.
