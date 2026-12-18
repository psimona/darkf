---
status: draft
related: [daemon-hook]
---

# Journal readers: how an optional outside program learns that a run exists

## Problem

The journal is the durable record of a run, and nothing else needs to be
(`PHILOSOPHY.md`). A program outside this repository can follow runs by
reading journals. It needs to learn two things from the CLI: that a run
exists, and where its run root is. Without a rule, the reader scans the disk,
or the CLI waits on the reader, or the CLI changes behavior when no reader is
installed. Each of these hurts the open-source tool for a feature that most
users do not have.

## Requirements

- REQ-1 (Must): The CLI shall work the same with no reader installed. No
  command shall fail, warn, or print because a reader is missing.
- REQ-2 (Must): When a user has not enabled a reader, the CLI shall not start
  one and shall print nothing about it.
- REQ-3 (Must): When a user runs `darkf run` or `darkf start` and has enabled
  a reader, the CLI shall start the reader if it is not running and shall pass
  it the run root. The CLI shall not wait for the reader to answer.
- REQ-4 (Must): When the reader does not start or does not answer, the run
  shall continue and shall end with the same result and the same exit code.
- REQ-5 (Must): The CLI shall host the command names `darkf login`,
  `darkf logout`, and `darkf status`. Each shall hand over to the reader. When
  no reader is installed, each shall print one line that says so and exit
  non-zero.
- REQ-6 (Should): The commands of REQ-5 shall appear in `darkf --help` with
  the note that they need a reader.
- REQ-7 (Must): The CLI shall pass nothing but the run root and the command
  that ran. The reader takes everything else from the journal.

## Non-goals

- NG-1: What a reader does with a journal. The reader's own repository owns
  that.
- NG-2: A run index, a scan of known roots, or a field in the journal.
- NG-3: Installing a reader.

## Decisions, assumptions, open questions

- D-1: The command names live in `darkf` and stay there. A separate binary
  would force users to learn a second name for an optional feature.
- D-2: The CLI tells the reader about runs (a handshake at `run`, `start`,
  `login`, and `status`). The reader does not scan.
- D-3: The reader, not the journal, decides which runs it handles. See
  `journal` D-7.
- OQ-1: How the CLI finds the reader (a path in the user config, or a name on
  `PATH`).

## Changelog

- 2026-12-05: New spec.
