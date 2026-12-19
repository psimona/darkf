---
status: implemented
---

# Stale running pointer: a cached `running` entry defers to the journal

## Context

The registry entry is a pointer and a best-effort cache. The journal states
the outcome of a run. `registry-lifecycle` wrote that contract down
(`docs/specs/_built/registry-lifecycle/spec.md` states that commands
never trust the cache alone once the PID is dead) and left the stale-entry
decision open. Its Open question 3 asks whether `status` should suggest
deleting a stale entry or stay read-only.

A consumer repository answered it the hard way. During a series of runs
(2026-12-04/05), one run died 3 ms after start. Its journal carries the terminal `[-]`
marker. Its registry entry stayed at `status: "running"` with
`finishedAt: null`. Every later `darkf status` and `darkf monitor` printed
the phantom warning, `cached "running" but its PID is gone`, until an
operator deleted the pointer by hand. The registry update in the worker is
best-effort by design and swallows its own failure. So any death between
the terminal journal write and the registry update produces this phantom.
The entry then lies, the journal states the outcome, and nothing
reconciles them.

## Goals

A finished run never lingers as a phantom `running` pointer. Every command
that resolves a run reports the journal outcome. The registry heals itself
on read.

## Non-goals

- NG-1 — No auto-restart of failed, crashed, host-died, or orphaned runs
  (the Non-goals of `registry-lifecycle` stay unchanged).
- NG-2 — No cross-host reconciliation. The boot-id comparison stays
  per-host (`registry-lifecycle` Design 3).
- NG-3 — No schema bump. The entry keeps `schemaVersion: 1`. Healed fields
  are the existing optional fields, and entries without them stay readable.
- NG-4 — No reconciliation without journal evidence. A dead PID with a
  missing, empty, or unparseable journal keeps the `orphaned` and
  `host-died` semantics of today, and the entry stays untouched.

## Requirements

- **REQ-1** (Must): When a `darkf` command resolves a run whose registry
  entry is cached `running`, whose PID is dead, and whose journal carries a
  terminal marker (`[+]` or `[-]`), the system shall report the terminal
  state derived from the journal with the normal exit-code semantics of
  that state, and the system shall not print the cached-running warning.
- **REQ-2** (Must): When the conditions of REQ-1 hold, the system shall
  write the journal-derived `status` and `finishedAt` into the registry
  entry. If the registry is unwritable, the system shall still report the
  journal-derived state and continue the command.
- **REQ-3** (Must): When the system heals an entry under REQ-2, the system
  shall change only `status` and `finishedAt`. Every other field stays as
  written at start time.
- **REQ-4** (Must): While the PID of the run is alive, the system shall not
  reconcile or rewrite the entry.
- **REQ-5** (Must): If the PID is dead and the journal has no terminal
  marker, the system shall keep the classification of today (`orphaned`,
  or `host-died` per the boot-id comparison) and leave the entry untouched.
- **REQ-6** (Should): When a command heals an entry under REQ-2, the system
  shall print one line that names the healing, the journal-derived state,
  and the run id, so a healed pointer stays legible next to a pointer an
  operator healed by hand.

## Constraints

- **CON-1** — The journal is the source of truth, and the entry is a
  pointer and a best-effort cache (`registry-lifecycle`, Problem and Root
  cause). This feature enforces that contract. It never lets the entry
  override the journal.
- **CON-2** — No new dependencies and no network access. Reconciliation
  reads the journal and the entry from disk only, per the zero-dependency
  commitment of the repo (self-update CON-2).
- **CON-3** — The terminal-marker vocabulary is the existing journal
  grammar (`[+]` and `[-]`, parsed by the shared terminal classifier). This
  feature adds no journal syntax.

## NFRs

- **NFR-1** (Must): While a command reconciles an entry, the system shall
  add at most one output line beyond the existing output of the command
  (the REQ-6 line), so agents and tooling that parse stdout stay stable.
- **NFR-2** (Must): While reconciliation runs, the system shall finish it
  or abandon it within 100 ms on a local disk. It is two file reads and one
  file write, bounded like the other file work of the CLI.

## Cut-lines

Deferred past this increment:

- Deleting a healed entry instead of updating it. Healing keeps the run
  listed with its true outcome. Deletion loses that history.
- Migrating old phantom entries in bulk. Heal-on-read covers them one at a
  time, lazily, as commands touch them.
- Reconciling `engineVersion` or other late-added fields from the journal.
  Only `status` and `finishedAt` heal (REQ-3).

## Decisions, assumptions, open questions

Decisions:

- D-1 — Reconcile on read, not only at the worker. The registry update in
  the worker already exists and is best-effort by design. It cannot cover
  its own death. A kill can land between the journal write and the
  registry write, or a write failure can stay swallowed. A read-side reconcile is the safety net
  that covers every death path, and it needs no new writer process.
- D-2 — Self-heal, not suggest-delete. This answers Open question 3 of
  `registry-lifecycle`. Suggesting deletion leaves the reconciliation to
  the user. A consumer repository did it by hand twice in two days. Healing
  keeps the run listed with its true outcome and removes the phantom.
- D-3 — Trust the terminal marker of the journal over the cached `running`
  status only when the PID is dead (REQ-1, REQ-4). A live worker owns its
  entry. A journal read mid-run must not race the writes of the worker.

Assumptions:

- A-1 — Only the worker writes the journal of a run. A terminal marker in
  the journal therefore means the worker reached its outcome, dead or
  alive since.
- A-2 — The shared terminal classifier already maps a journal terminal
  marker into the `RegistryStatus` vocabulary. Reconciliation reuses it
  and does not re-parse.

Open questions: none. The evidence from the consumer repository resolved Open
question 3 of `registry-lifecycle` (D-2).

## Changelog

- 2026-12-05 — Renamed from `registry-reconcile` to `stale-running-pointer`.
  The old name named the mechanism. The new one names the failure mode: a
  finished run that still claims to be live.
- 2026-12-05 — First draft. Born from the run feedback of a
  consumer repository (a phantom pointer, deleted by hand) and from the
  stale-entry question in `registry-lifecycle`.
