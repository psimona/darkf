---
status: implemented
---

# CLI help: `--help`, `help <command>`, and no flag read as a workflow

## Problem

`darkf --help` prints `no workflow for '--help'` and a list of the paths it
tried. `main()` in `src/cli/index.ts` dispatches on the first argument, and an
argument that matches no command falls through to a back-compat rule that
reads it as a workflow name. A flag therefore reads as a workflow name, and a
new command would collide with any directory of the same name.

A person or an agent that probes the CLI cannot learn the commands from the
CLI. The only list is the `workflows` command, and that lists workflows, not
commands.

## Requirements

- REQ-1 (Must): When a user runs `darkf --help`, `darkf -h`, or `darkf help`,
  the system shall print every command with one line of purpose, and shall
  exit 0.
- REQ-2 (Must): When a user runs `darkf help <command>` or `darkf <command>
  --help`, the system shall print the usage of that command: its arguments and
  its flags. The command shall not run.
- REQ-3 (Must): The system shall not read an argument that starts with `-` as a
  workflow reference. An unknown flag shall print the usage line and exit with
  a non-zero code.
- REQ-4 (Must): Help shall make no network call and shall write no state. It
  shall skip the update gate and the skills probe, as `upgrade` and `setup`
  skip them.
- REQ-5 (Must): A test shall fail when a command that `main()` dispatches has
  no entry in the help text, or when an entry names a command that `main()`
  does not dispatch. `__worker` is internal and stays out of the help.
- REQ-6 (Should): When a user runs `darkf help <name>` for a name that is not
  a command, the system shall say so and shall not treat the name as a
  workflow reference.

- REQ-7 (Must): When a user runs `darkf <word>` and the word is not a command,
  the system shall not read it as a workflow reference. It shall print an
  error that names `darkf run <word>` and exit 2. `darkf run` is the only way
  to run a workflow.

## Non-goals

- NG-1: Shell completion and a man page.
- NG-2: The workflow reference rules of `run`, `start`, and `render`.
- NG-3: The behavior of a bare `darkf` with no arguments.

## Design

One table in the CLI module lists each command with its summary, its usage
line, and its flags. The help text comes from that table. `main()` keeps its
`if (cmd === …)` chain for now. A test reads the chain and the table and
compares the two sets (REQ-5), so a new command with no help entry fails
`bun run check`.

`main()` checks for `--help`, `-h`, and `help` before the update gate and the
skills probe, so that help stays offline and silent (REQ-4).

## Decisions, assumptions, open questions

- D-1: A table for help text, with the dispatch chain unchanged. Moving the
  dispatch itself into the table is a larger change with no user-visible gain.
- D-2: The bare form `darkf <dir>` is gone. One rule keeps the command list
  free to grow. A bare `darkf` with no argument still runs the workflow in the
  current directory (NG-3).
- OQ-1: Whether the table should also drive dispatch later, so that a command
  and its help can never drift. The test of REQ-5 covers the gap until then.

## Changelog

- 2026-12-04: New spec. Found while moving the spec workflow out of the
  repository: an agent probed the CLI with `--help` and got a workflow error.
- 2026-12-04: Implemented (`src/cli/help.ts`). The
  help table is `COMMANDS`, and a test compares it with the dispatch chain
  (REQ-5). An unknown option exits 2 (REQ-3).
- 2026-12-05: REQ-7 and D-2. The bare form `darkf <dir>` no longer runs a
  workflow. Breaking below 1.0, noted in the 0.10.0 changelog.
