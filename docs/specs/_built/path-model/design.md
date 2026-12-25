---
status: approved
related: []
approved_by: pipeline
---

# Clean path model Design Document

## Need

Path names such as `rootDir`, `projectRoot`, `storageRoot` and `baseDir` overlap. Contributors must trace code to learn what a name means, and the plugin once showed runs in the wrong worktree (REQ-1, REQ-15). This design gives each path one name and one owner, in one path module in `darkf/src/core/run-paths.ts`. The engine, CLI, plugin, docs and skills use it. The users are darkf contributors and workflow authors (REQ-10).

## Success Criteria

- Five public roots exist and no other root name appears in a public type (REQ-1, REQ-8).
- From a linked worktree, `gitRoot` is the worktree and `darkfRoot` is the main checkout (REQ-2, REQ-3).
- `runDir` equals `<darkfRoot>/.darkf/run/<runId>` (REQ-4).
- A registry file from a worktree holds `cwd`, `gitRoot`, `workflowDir` and no `darkfRoot`. An old-shape file is skipped (REQ-5, REQ-6).
- A script node writes to the three `info.dirs` paths with no `.darkf` join (REQ-7).
- A custom runner receives `scriptsDir` and a script with `file: "probe.ts"` loads from `<workflowDir>/scripts/probe.ts` (REQ-9).
- A fresh run lists `process/`, `record/` and `scratch/`, and the first journal line shows `formatVersion` 2 (REQ-11, REQ-12).
- The CLI and plugin read the same journal, task list and artifacts for a worktree run, and a sibling worktree sees none of them (REQ-13, REQ-15).
- `doctor`, `help`, docs and skills use the new names (REQ-14, REQ-16).

## Non-Functional Requirements

| NFR ID | Requirement Summary | Design Response | Verification Approach |
|--------|---------------------|-----------------|-----------------------|
| NFR-1 | Tests pass, zero old names | Mechanical rename in one change set. No alias exports. | `bun run test` in both packages, plus a grep for the five old names that returns zero path uses. |
| NFR-2 | No hand-built `.darkf` joins | Every derived path is a function in the path module. | A grep for `".darkf"` outside `run-paths.ts` and its tests returns zero hits. |

## Components and Composition

| Component | Phrase | In | Out |
|---|---|---|---|
| `core/run-paths.ts` (changed) | Owns all path derivation | `gitRoot`, `darkfRoot`, `workflowDir`, `runId` | Public and private paths |
| `kit/registry.ts` (changed) | Resolves roots, reads and writes registry entries | `cwd` | `gitRoot`, `darkfRoot`, `RegistryEntry` |
| `engine/run.ts`, `kit/nodes.ts` (changed) | Build `DispatchInfo` and `scriptsDir` | roots, `runId` | `DispatchInfo`, `scriptsDir` |
| `cli` commands (changed) | Resolve roots through the shared module | `cwd` | run paths |
| `core/journal.ts` (changed) | Rejects a journal whose `formatVersion` differs from `JOURNAL_FORMAT_VERSION` | journal file | journal or `UnsupportedJournalVersionError` |
| `darkf-opencode-plugin/src/locate.ts` (changed) | Lists runs from `darkfRoot`, filters by `gitRoot` | `cwd` | run entries |

The CLI and the plugin call `kit/registry.ts` to resolve roots. The CLI and the plugin read journals through `core/journal.ts`. They show `UnsupportedJournalVersionError` as a failure message. `kit/registry.ts` and the engine call `core/run-paths.ts` for every derived path.

```mermaid
flowchart LR
    CLI["darkf CLI"] -->|"cwd"| KIT["kit (registry, nodes)"]
    PLUGIN["opencode plugin"] -->|"cwd, gitRoot filter"| KIT
    KIT -->|"roots, runId"| CORE["core (run-paths)"]
    ENGINE["engine (run)"] -->|"roots, runId"| CORE
    ENGINE -->|"DispatchInfo, scriptsDir"| KIT
```

```mermaid
flowchart TD
    subgraph core
        RP["run-paths: public and private derivation (changed)"]
        REC["records: JOURNAL_FORMAT_VERSION = 2 (changed)"]
        JRN["journal: version check, UnsupportedJournalVersionError (changed)"]
    end
    subgraph kit
        REG["registry: gitRootOf, darkfRootOf, RegistryEntry (changed)"]
        OLD["storageRootOf, journalPathFor, runArtifactsDir (deleted)"]
        NODES["nodes: DispatchInfo and scriptsDir build (changed)"]
    end
    subgraph engine
        RUN["run: passes runDir and cwd (changed)"]
    end
    subgraph cli
        CMD["run, start, status, monitor, report, doctor, help (changed)"]
    end
    subgraph plugin
        LOC["locate: darkfRoot list, gitRoot filter (changed)"]
    end
    REG -->|"gitRoot, darkfRoot"| RP
    RUN -->|"runDir, dirs"| NODES
    NODES -->|"paths"| RP
    CMD -->|"cwd"| REG
    LOC -->|"cwd"| REG
    RUN -->|"formatVersion"| REC
    JRN -->|"expected version"| REC
```

## Domain Types

### core/run-paths owns

```ts
type DarkfRoot = string // changed: was storageRoot. Main repo root holding .darkf/
type RunDir = string // new: <darkfRoot>/.darkf/run/<runId>
```

`core/run-paths` owns every path derivation. `kit`, `engine`, `cli` and the plugin read it. Dependencies point toward `core` only.

- **`cwd`.** Invocation directory, captured at launch. Agents and scripts run here (REQ-1).
- **`gitRoot`.** Nearest ancestor of `cwd` with `.git` (REQ-2).
- **`darkfRoot`.** Derived from `gitRoot` through the `.git` worktree metadata (REQ-3).
- **`workflowDir`.** Folder holding `workflow.ts` (REQ-1).
- **`runDir`.** `darkfRoot/.darkf/run/<runId>/` (REQ-4).
- **Public derived.** `scriptsDir`, `journalFile`, `taskListFile` and `dirs.handoff`, `dirs.artifacts`, `dirs.scratch` (REQ-7, REQ-9). `journalFile` and `taskListFile` are public because readers such as the OpenCode plugin locate a run's journal and task list through them.
- **Private derived.** `registryDir`, `registryEntryFile`, `processDir`, `pidFile`, `logFile`, `recordDir`, `handoffDir`, `handoffFile`, `artifactsDir`, `visitArtifactsDir`, `scratchDir`. The module does not export them for callers outside `darkf` (REQ-10).

### kit owns

```ts
interface RegistryEntry { cwd: string; gitRoot: string; workflowDir: string /* ... */ } // changed: rootDir, storageRoot removed
interface DispatchInfo { cwd: string; runDir: string; dirs: { handoff: string; artifacts: string; scratch: string } } // changed
```

`kit` owns both types. The engine, scripts and the plugin read them.

- **`RegistryEntry`.** Stores no `darkfRoot`, because the file location gives it (REQ-5). The reader skips an entry with missing new fields (REQ-6).
- **`DispatchInfo`.** Has no `rootDir`, `storageRoot` or `dirs.workspace` (REQ-7, REQ-8).
- **`scriptsDir`.** Replaces `baseDir` in the script runner argument (REQ-9).

## Storage

### Run folder layout and journal version

Design-originated detail for REQ-11 and REQ-12. The layout under `runDir` is `process/{pid,log}`, `record/{journal.jsonl,handoff/,artifacts/}`, `scratch/` and `tasks.json`. `workspace/` becomes `scratch/`. `JOURNAL_FORMAT_VERSION` in `darkf/src/core/records.ts:243` rises from 1 to 2 (CON-1). There is no data migration (NG-1).

#### Field Classification

| Field | Authored (stored) | Derived (recomputed) | Storage home |
|---|---|---|---|
| `RegistryEntry.cwd` | yes | no | `<darkfRoot>/.darkf/registry/<runId>.json` |
| `RegistryEntry.gitRoot` | yes | no | same file |
| `RegistryEntry.workflowDir` | yes | no | same file |
| `darkfRoot` | no | yes | recomputed from `gitRoot`, or from the registry file location |
| `runDir` | no | yes | recomputed from `darkfRoot` and `runId` |

### Data Lifecycle

No new delete path. The existing run and registry cleanup keeps its rules in `docs/adr/0001-data-lifecycle.md`. The old `workspace/` folders stay on disk and the system never reads them (NG-1).

## Core Logic

### Root resolution (REQ-2, REQ-3)

`kit/registry.ts` owns it.

**Steps:**
1. Start at `cwd`. Walk up until a directory has a `.git` entry. That is `gitRoot`. With none found, use `cwd` (A-3).
2. If `.git` is a file that points to a worktree gitdir, read `commondir` and take the parent of the resolved common dir. That is `darkfRoot`.
3. Otherwise `darkfRoot` equals `gitRoot`.

**Example:** `cwd=/r/wt/a/src`, `.git` file in `/r/wt/a`, common dir `/r/.git`. Then `gitRoot=/r/wt/a` and `darkfRoot=/r`.

### Path derivation (REQ-4, REQ-10)

`core/run-paths.ts` owns it. Each derived path is one function of the roots. `runDir = darkfRoot/.darkf/run/<runId>`. `journalFile = runDir/record/journal.jsonl`. `scratchDir = runDir/scratch`. `scriptsDir = workflowDir/scripts`. Callers pass roots and never join `.darkf` themselves (NFR-2).

### Dispatch info (REQ-7, REQ-9)

The engine builds `DispatchInfo` from `cwd` and `runDir` and fills `dirs` from the path module. It passes `scriptsDir` to the script runner. Script nodes run with `cwd` set to `info.cwd`.

### Registry reading (REQ-5, REQ-6)

The reader parses each entry and keeps it only if `cwd`, `gitRoot` and `workflowDir` are strings (A-1). `storageRootOf` and `journalPathFor` are deleted. Callers compute `journalFile` from the `darkfRoot` they already hold (REQ-13).

### Plugin filtering (REQ-15)

`locate.ts` lists entries from `darkfRoot` of the current `cwd` and keeps those with `entry.gitRoot === gitRoot(cwd)`. A sibling worktree has another `gitRoot` and sees none.

## Failure Behavior

| Condition | Result |
|---|---|
| Registry entry lacks `cwd`, `gitRoot` or `workflowDir` | The reader skips the entry. The run list omits it (REQ-6). |
| Journal has `formatVersion` 1 or above 2 | The reader throws the new `UnsupportedJournalVersionError` (REQ-12, A-2). |
| No `.git` above `cwd` | `gitRoot` and `darkfRoot` equal `cwd` (A-3). |
| Worktree `commondir` unreadable | `darkfRoot` equals `gitRoot`, as today. |

- Registry files and journals are local and untrusted. The reader validates field types before use.
- Paths in entries are not executed. They are read only.

## Delivery Order

1. Add the new names and derivations to `core/run-paths.ts`, and raise `JOURNAL_FORMAT_VERSION`.
   Add the version check and `UnsupportedJournalVersionError` to `core/journal.ts`. Replace the 'higher version still reads' test in `darkf/src/core/journal.test.ts` with tests that reject versions 1 and 3.
2. Rename in `kit/registry.ts`, `kit/nodes.ts` and `engine`, and delete `storageRootOf`, `journalPathFor` and `runArtifactsDir`.
3. Update the CLI commands, then the plugin and its tests.
4. Update docs, skills and the glossary, then run both test suites and the NFR greps.

All steps ship in one release, because a partial rename breaks the public surface.

## Dependencies and Risks

- **journal:** `journal REQ-5`, `REQ-7`, `REQ-15` and its version and path-source decisions define the folder tree, artifact folders, version rule and single path source. This spec changes the tree names.
- **agent-handoff, detached-run-monitor, opencode-visualizer:** their `rootDir`, `projectRoot` and `baseDir` surfaces are replaced here.
- Risk: A missed rename leaves a path that reads the wrong folder. NFR-1 and NFR-2 greps and the worktree tests catch it.
- Risk: Runs started before the change become invisible. NG-1 accepts this on 0.x.
