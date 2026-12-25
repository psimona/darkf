---
status: approved
appetite: medium
---

# Clean path model

## Problem

The codebase uses `rootDir`, `projectRoot`, `workspace`, `baseDir`, and `storageRoot` for paths that describe different things. A name can mean the invocation directory, the worktree root, the workflow source folder, or the folder that holds `.darkf/`. Contributors must trace implementations to understand which folder a name means, and the recent worktree change showed how this overlap causes a plugin to show runs in the wrong workspace.

## Goals

- G-1: A contributor can infer a path's meaning from its name without tracing the implementation.
- G-2: Each public path root and each derived folder has one definition and one owner.
- G-3: Worktree scoping, run storage, CLI commands, and plugin behavior keep working after the rename.
- G-4: The 0.x surface stays clean, with no compatibility aliases for the replaced names.

## Core elements

### Public

- **Defined** — Named roots that are stored, passed in, or resolved as public inputs.
  - **`cwd`** — Invocation working directory captured at launch. Where agents and scripts run.
  - **`gitRoot`** — Nearest ancestor containing `.git`. The checkout or worktree identity.
  - **`darkfRoot`** — Main repository root holding `.darkf/`. Resolved from `gitRoot`.
  - **`workflowDir`** — Resolved folder containing `workflow.ts`.
  - **`runDir`** — `.darkf/run/<runId>/`. Computed from `darkfRoot` and the run id.
- **Derived** — Public values computed from the defined roots.
  - **`scriptsDir`** — `workflowDir/scripts/`. Passed to custom script runners instead of `baseDir`.
  - **`DispatchInfo.dirs`**
    - **`handoff`** — `runDir/record/handoff/`.
    - **`artifacts`** — `runDir/record/artifacts/`.
    - **`scratch`** — `runDir/scratch/`. Replaces `dirs.workspace`.

### Private

- **Defined** — None. All private paths derive from public roots.
- **Derived**
  - From `gitRoot`:
    - **`darkfRoot`** — Follows `.git` worktree metadata to the main repository root.
  - From `workflowDir`:
    - **`scriptsDir`** — `workflowDir/scripts/`.
  - From `darkfRoot`:
    - **`registryDir`** — `darkfRoot/.darkf/registry/`.
    - **`registryEntryFile`** — `registryDir/<runId>.json`.
  - From `runDir`:
    - **`processDir`** — `runDir/process/`.
      - **`pidFile`** — `processDir/pid`.
      - **`logFile`** — `processDir/log`.
    - **`recordDir`** — `runDir/record/`.
      - **`journalFile`** — `recordDir/journal.jsonl`.
      - **`handoffDir`** — `recordDir/handoff/`. Public through `DispatchInfo.dirs.handoff`.
        - **`handoffFile`** — `handoffDir/<step>-<nodeId>.<attempt>.json`.
      - **`artifactsDir`** — `recordDir/artifacts/`. Public through `DispatchInfo.dirs.artifacts`.
        - **`visitArtifactsDir`** — `artifactsDir/<step>-<nodeId>.<attempt>/`.
    - **`scratchDir`** — `runDir/scratch/`. Public through `DispatchInfo.dirs.scratch`.
    - **`taskListFile`** — `runDir/tasks.json`.

- E-1: The public defined path roots are `cwd`, `gitRoot`, `darkfRoot`, `workflowDir`, and `runDir`, each with one meaning.
  - Confirmed by: The reference docs list only these five defined path roots, and a workflow script uses `info.cwd` and `info.runDir` without joining `.darkf` paths by hand.
- E-2: `gitRoot` is the nearest ancestor containing `.git`, so a linked worktree keeps its own root. `darkfRoot` is derived from `gitRoot` and resolves to the main repository root that holds `.darkf/`.
  - Confirmed by: A run launched from a linked worktree writes its registry and journal under the main checkout, and the plugin shows that run in the launching worktree but not in a sibling worktree.
- E-3: `RegistryEntry` records `cwd`, `gitRoot`, and `workflowDir`. It stores no `darkfRoot` because the registry file location already gives the darkf root.
  - Confirmed by: A registry file from a linked worktree shows `cwd` and `gitRoot` for that worktree, its `workflowDir`, and no `darkfRoot` field.
- E-4: Nodes receive `DispatchInfo.cwd`, `DispatchInfo.runDir`, and `DispatchInfo.dirs` with `handoff`, `artifacts`, and `scratch`. The old `rootDir`, `storageRoot`, and `dirs.workspace` fields are gone.
  - Confirmed by: A script node writes to the three `info.dirs` paths and reads `info.runDir`, with no `.darkf` path arithmetic.
- E-5: The script runner receives `scriptsDir`, derived from `workflowDir`; the public `baseDir` name is gone.
  - Confirmed by: A script node with `file: "probe.ts"` still loads from `<workflowDir>/scripts/probe.ts` and runs with `cwd` set to `info.cwd`.
- E-6: One path module derives all private registry and run paths from the public roots, and exposes only the public derived paths.
  - Confirmed by: A fresh run shows the documented folder tree, and the CLI and plugin read the same journal, task list, and artifacts for a run launched from a linked worktree.
- E-7: The run layout renames the `workspace/` folder to `scratch/`. The journal `formatVersion` rises because a file location changes.
  - Confirmed by: `ls .darkf/run/<runId>` shows `process/`, `record/`, and `scratch/`, with no `workspace/` folder, and the first journal line shows the higher `formatVersion`.

## Interaction and reporting surfaces

- **Workflow scripts and agent runners**: Read `info.cwd`, `info.runDir`, and `info.dirs` instead of `rootDir`, `storageRoot`, `dirs.workspace`, and hand-built `.darkf` joins.
- **Custom script runners**: Receive `scriptsDir` instead of `baseDir`; the script node still gets `DispatchInfo`.
- **Registry files**: Use the new fields `cwd` and `gitRoot`; old field names are not read.
- **CLI**: `darkf run`, `start`, `status`, `monitor`, and `report` use `gitRoot` and `darkfRoot` through the shared path module. `darkf doctor` and `help` show the updated names.
- **OpenCode plugin**: Finds runs from `darkfRoot` and filters them by `gitRoot`, so each worktree sees only its own runs.
- **Docs and skills**: Show the new names and folder tree.

## Non-goals

- No migration or compatibility aliases for existing registry entries, journals, or `workspace/` folders.
- No new run discovery source, launch index, or cross-project search.
- No new daemon, reporting, or plugin feature.
- No Windows path behavior beyond what the current code supports.

## Existing behavior

- `journal REQ-5` owns the `.darkf/` and run folder tree.
- `journal REQ-7` and `journal REQ-15` own the artifact and handoff folders.
- `journal D-12` requires a `formatVersion` rise when a file location changes.
- `journal D-19` requires all run paths from one shared source.
- Earlier specs `agent-handoff`, `detached-run-monitor`, and `opencode-visualizer` define the current `rootDir`, `projectRoot`, and `baseDir` surfaces that this idea replaces.

## Platform principles

- Pre-1.0 releases choose a clean public surface over compatibility aliases.
- One concept gets one name across types, CLI, registry, docs, and skills.
- Path derivation lives in one module; callers do not join `.darkf` paths by hand.

## Decisions

- D-1: Use a full breaking rename with no compatibility aliases, because the project is still on 0.x and the owner chose a clean surface.
- D-2: Name the invocation working directory `cwd`. It is the standard short name; `workDir` is ambiguous with the worktree, and `currentWorkingDirectory` is too long for a field.
- D-3: Name the nearest `.git` ancestor `gitRoot`, replacing `workspaceRoot` and `projectRoot`. Derive `darkfRoot` from `gitRoot`.
- D-4: Keep five public defined roots and a small public derived set. Everything below `runDir` or `darkfRoot` that is not in `DispatchInfo.dirs` is private derived.
- D-5: Pass `runDir` to `DispatchInfo` and remove `DispatchInfo.storageRoot`, so nodes use the run root directly.
- D-6: Remove `RegistryEntry.storageRoot`, `storageRootOf`, and `journalPathFor`, because the registry location and caller already know `darkfRoot`.
- D-7: Rename the run scratch folder from `workspace/` to `scratch/`, with the journal `formatVersion` rise required by `journal D-12`.
- D-8: Name the root holding `.darkf/` `darkfRoot`, replacing `storageRoot`, so the name names darkf's root directly.

## Open questions

- none
