---
status: approved
related: [journal]
approved_by: pipeline
---

# PRD: Clean path model

## Context

The code uses `rootDir`, `projectRoot`, `workspace`, `baseDir` and `storageRoot` for paths that mean different things. A contributor must read the implementation to learn which folder a name means. The worktree change showed the cost: the plugin showed runs in the wrong workspace. This spec gives each path one name, one definition and one owner. It touches the engine, the CLI, the registry, the OpenCode plugin, the docs and the skills.

## Goals

- A contributor infers a path's meaning from its name.
- Each public root and derived folder has one definition and one owner.
- Worktree scoping, run storage, the CLI and the plugin work as before, with no compatibility aliases.

## Non-goals

- NG-1: No migration or alias for old registry entries, journals or `workspace/` folders.
- NG-2: No new run discovery source, launch index or cross-project search.
- NG-3: No new daemon, reporting or plugin feature.
- NG-4: No Windows path behavior beyond what the current code supports.

## Requirements

### Path vocabulary

- REQ-1 (Must): The system shall expose exactly five public defined path roots: `cwd`, `gitRoot`, `darkfRoot`, `workflowDir` and `runDir`, each with one meaning. (E-1)
- REQ-2 (Must): The system shall resolve `gitRoot` as the nearest ancestor of `cwd` that contains `.git`, so a linked worktree keeps its own root. (E-2)
- REQ-3 (Must): The system shall resolve `darkfRoot` from `gitRoot` as the main repository root that holds `.darkf/`, also when `gitRoot` is a linked worktree. (E-2)
- REQ-4 (Must): The system shall compute `runDir` as `.darkf/run/<runId>/` under `darkfRoot`. (E-1)

### Registry and dispatch surfaces

- REQ-5 (Must): The registry entry shall record `cwd`, `gitRoot` and `workflowDir` and shall record no `darkfRoot`. (E-3)
- REQ-6 (Must): The registry reader shall ignore entries that lack the new fields and shall not read the old field names. (E-3)
- REQ-7 (Must): Each node shall receive `DispatchInfo.cwd`, `DispatchInfo.runDir` and `DispatchInfo.dirs` with `handoff`, `artifacts` and `scratch`. (E-4)
- REQ-8 (Must): The system shall remove `rootDir`, `storageRoot`, `baseDir` and `dirs.workspace` from every public type, with no alias. (E-4)
- REQ-9 (Must): A custom script runner shall receive `scriptsDir`, derived as `workflowDir/scripts/`, and a script node shall run with `cwd` set to `DispatchInfo.cwd`. (E-5)

### Path module and run layout

- REQ-10 (Must): One path module shall derive every private registry and run path from the public roots and shall export only the public derived paths. (E-6)
- REQ-11 (Must): A fresh run shall create `process/`, `record/` and `scratch/` under `runDir` and no `workspace/` folder. (E-7)
- REQ-12 (Must): The journal `formatVersion` shall rise by one, and a reader shall reject any journal whose `formatVersion` differs from the supported version 2. (E-7)

### Consumers

- REQ-13 (Must): The `darkf run`, `start`, `status`, `monitor` and `report` commands shall resolve paths through the shared path module and shall read the same journal, task list and artifacts for a run launched from a linked worktree. (E-6)
- REQ-14 (Should): The `darkf doctor` and `help` output shall use the new path names. (E-1)
- REQ-15 (Must): The OpenCode plugin shall find runs from `darkfRoot` and shall show a worktree only the runs whose `gitRoot` matches it. (E-2)
- REQ-16 (Should): The docs and skills shall show the new names and the new folder tree. (E-1)

## Constraints

- CON-1: The `journal` spec requires a `formatVersion` rise when a file location changes.
- CON-2: The `journal` spec requires all run paths to come from one shared source.

## NFRs

- NFR-1 (Must): The existing test suites of `darkf` and `darkf-opencode-plugin` pass after the rename, and a repository search finds zero uses of `rootDir`, `projectRoot`, `storageRoot`, `baseDir` and `dirs.workspace` as path names.
- NFR-2 (Must): No file outside the path module joins a `.darkf` path by hand. A repository search for `".darkf"` string joins outside that module returns 0 matches, and the check fails on any match.

## Decisions, assumptions, open questions

- D-1: Full breaking rename, no aliases, because the project is on 0.x.
- D-2: Name the invocation directory `cwd`, the standard short name.
- D-3: Name the nearest `.git` ancestor `gitRoot` and derive `darkfRoot` from it.
- D-4: Five public defined roots. All other paths below `runDir` or `darkfRoot` stay private unless listed in `DispatchInfo.dirs`.
- D-5: Pass `runDir` to `DispatchInfo` and remove `storageRoot`.
- D-6: Remove `RegistryEntry.storageRoot`, `storageRootOf` and `journalPathFor`, because callers already know `darkfRoot`.
- D-7: Rename `workspace/` to `scratch/` and raise `formatVersion` (CON-1).
- D-8: Name the root holding `.darkf/` `darkfRoot`.
- A-1: A registry entry with old field names is skipped, not repaired. A test seeds an old-shape file and expects the run list to omit it.
- A-2: No version check exists today. This spec adds it. The journal reader rejects a journal whose `formatVersion` differs from `JOURNAL_FORMAT_VERSION`, including version 1. A test reads a version 1 journal and expects the new `UnsupportedJournalVersionError`.
- A-3: `darkfRoot` falls back to `gitRoot` when `.git` is a directory, and falls back to `cwd` when no `.git` exists, as the current code does. A test runs outside any repository.

## Changelog

- 2026-12-24: Draft from approved idea.
