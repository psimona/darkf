---
status: approved
---

# CLI self-update — PRD

## Context

darkf publishes to npm as `@psimona/darkf`. A `v*` tag stages a release, and a
maintainer approves it (`release.yml`). An installed copy never learns about a
new release. Updating means remembering `bun install -g @psimona/darkf`. This
feature adds a daily startup check and a `darkf upgrade` command.

## Goals

Installed users learn about new releases without doing anything. A user
updates darkf with one command. The check never disturbs agent-driven use.

## Non-goals

- NG-1 — No auto-install at startup. Startup only notifies. Updating stays explicit.
- NG-2 — No updating of non-npm installs. A `pack:local` HEAD snapshot and
  the `file:` pin in the consumer repo keep their own scripts.
- NG-3 — No release channels, prerelease switching, or version pinning.
- NG-4 — No config surface beyond one key. `checkIntervalHours` in
  `~/.config/darkf/config.json` is the whole configuration; everything else
  stays code plus the `DARKF_NO_UPDATE_CHECK` environment variable.
- NG-5 — No per-project state. Nothing goes in `.darkf/`.

## Requirements

### REQ-1 — Startup update check (Must)

When a `darkf` command other than `upgrade` starts, the system shall compare
the installed version with the latest version published on npm. By default
this runs on every invocation; REQ-2's configured interval thins it.

### REQ-2 — Configured check interval (Must)

When `~/.config/darkf/config.json` carries `{"checkIntervalHours": N}` with
N greater than zero, the system shall start at most one update check in any
N-hour period. A failed attempt counts as a check. Without the key (or with
a zero, negative, or corrupt value) every invocation checks.

### REQ-3 — Newer-version notice (Must)

While an update is available and `DARKF_NO_UPDATE_CHECK` is unset, the
system shall print one notice line as the first line of stdout on every
darkf command. The line names the latest version, the installed version,
`darkf upgrade`, and `darkf changelog`.

### REQ-4 — Silent failure (Must)

If the check fails (no network, non-200 response, bad JSON, or timeout), then
the system shall continue the started command with no added output and a
normal result.

### REQ-5 — Opt-out (Should)

When a user sets `DARKF_NO_UPDATE_CHECK` to a non-empty value, the system
shall run no check, make no registry request, and print no notice. The
update feature acts as absent. This does not block an explicit
`darkf upgrade`.

### REQ-6 — Upgrade when current (Must)

When a user runs `darkf upgrade` and the installed version equals the latest
published version, the system shall print that darkf is current and exit 0.

### REQ-7 — Upgrade when newer (Must)

When a user runs `darkf upgrade` and npm has a newer version, the system
shall update the installed darkf to that version and print the previous and
new versions.

### REQ-8 — Update the owning installation (Must)

When `darkf upgrade` runs, the system shall update the installation that owns
the running `darkf` command. After the upgrade, the `darkf` command runs the
new version.

### REQ-9 — Refuse unknown provenance (Must)

If no supported package manager lists `@psimona/darkf` as installed, then the
system shall print a short explanation and exit non-zero without changing the
installation.

### REQ-10 — Surface upgrade failures (Must)

If the registry fetch fails during `darkf upgrade`, then the system shall
print the failure reason and exit non-zero.

### REQ-11 — Notice survives between checks (Must)

When a check finds a newer version, the system shall record it, so later
invocations print the notice even when their own check fails. Finding the
current version installed clears the record.

### REQ-12 — Changelog command (Must)

When a user runs `darkf changelog`, the system shall print the newest
section of the installed package's changelog — everything before the second
section heading, capped at 80 lines. If the installed package has no
changelog, the system shall print one line naming the missing path and exit
zero.

### REQ-13 — Version skew check (Must)

When `darkf doctor` runs, the system shall compare the running engine
version with the version of the `@psimona/darkf` package the current
repository resolves, offline, and fail the check when their minor versions
drift. The check shall also name a newer published release from the
recorded latest-known version; it shall make no registry request. A
repository with no `@psimona/darkf` dependency passes the check.

### REQ-14 — Engine version on the run record (Must)

When a run starts, the system shall record the engine version on the run's
registry entry. `darkf status` and `darkf report` shall print it when
present. Entries written before the field existed stay readable without
it.

## Constraints

- CON-1 — darkf runs on Bun only: `#!/usr/bin/env bun` shebang,
  `engines.bun >=1.2`, and `Bun.*` APIs across the codebase. Node
  compatibility is a repo-wide question and outside this feature.
- CON-2 — The published package has zero dependencies. The check uses `fetch`
  and `Bun.semver` only.
- CON-3 — The CLI adds no flags. Behavior varies through code, per
  `PHILOSOPHY.md`. An environment variable is not a flag.

## NFRs

- NFR-1 (Must) — While an update check runs, the system shall finish it or
  abandon it within 2 seconds.
- NFR-2 (Must) — The feature adds zero package dependencies.
- NFR-3 (Must) — While the notice prints, the system shall print exactly one
  line before the output of the command itself.

## Cut-lines

Deferred past this increment:

- "Skip this version" memory (the `skipped_version` pattern in opencode).
- A `--method` override for the installer probe.
- A `darkf version` command.

## Decisions, assumptions, open questions

Decisions:

- D-1 — Check on every invocation by default (2026-12-05 revision; the
  original rule was once per 24 hours, and a release could sit unseen for a
  day on an active host). The registry request is bounded by the 2-second
  abort (NFR-1) and stays silent on failure (REQ-4). Hosts that must not
  pay the per-command request set `checkIntervalHours` (REQ-2), which
  restores the old cadence.
- D-2 — Stamp at `~/.local/state/darkf/last-update-check.json`. XDG state
  semantics fit. opencode keeps the same class of data in
  `~/.local/state/opencode/kv.json`. `.config/darkf/` would create a config
  home that nothing uses yet. The file also carries the newest known
  version, which keeps the notice alive between daily checks (REQ-11).
- D-3 — Notice on stdout, first line, on every invocation while an update
  is available. Agents and humans both see it. Cost accepted: the line
  shifts the output of each command down, so anything that parses stdout
  line-by-line must skip it. The one-line bound (NFR-3) keeps that cheap.
- D-4 — Choose the installer by probing bun, then npm. Refuse when neither
  lists the package. opencode probes the same way and refuses "unknown".
- D-5 — No Node support in this feature. Bun-only is a repo-wide commitment
  (CON-1). Recorded here because it limits who can run darkf.
- D-6 — The cadence config lives at `~/.config/darkf/config.json` under XDG
  config semantics, mirroring the state file's XDG state semantics (D-2).
  One key, tolerant read: a corrupt file is no configuration, not an error.

Assumptions:

- A-1 — `dist-tags.latest` on the npm packument is "the latest version".
- A-2 — `Bun.semver.order` orders every version darkf publishes correctly.
- A-3 — The state directory is writable. If it is not, the check degrades
  per REQ-4.

Open questions: none. We resolved the four open decisions on 2026-10-30.

## Changelog

- 2026-12-05 — Cadence inverted and the check made legible. The check runs
  every invocation by default; `checkIntervalHours` in
  `~/.config/darkf/config.json` restores the once-per-interval cadence
  (REQ-1, REQ-2, NG-4, D-1, D-6). The notice names `darkf changelog`
  (REQ-3), and that command prints the installed changelog's newest section
  (REQ-12). `darkf doctor` gains the offline version-skew check (REQ-13).
  Runs record and report the engine version (REQ-14).
- 2026-10-30 — Opt-out strengthened. `DARKF_NO_UPDATE_CHECK` now skips the
  check, the network call, and the notice (REQ-3, REQ-5). `darkf upgrade`
  stays available.
- 2026-10-30 — Notice moved to stdout as a persistent first line. REQ-3
  rewritten, REQ-11 and the new NFR-3 added, D-2 and D-3 updated. This
  replaces the earlier stderr-only decision.
- 2026-10-30 — First draft. Converted from the `spec.md` design sketch. It
  carries the four decisions from that sketch.
