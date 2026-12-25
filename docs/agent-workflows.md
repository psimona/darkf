# Authoring agent workflows

Lessons from the first real dogfood run (series-ordering: a repo-targeting
implement → verify → review loop over a Kotlin/Gradle repo). Everything here
came from a failure or near-failure in that run.

## Install + run

Install options:

- **Registry (default):** `bun install -g @psimona/darkf` — the released
  engine. Run workflow authoring against this; the workflows themselves
  can still live in a working tree (pass their path as the ref).
- **Dev machine (tracks the checkout):** `cd darkf && bun link` → a bare
  `darkf` on PATH that always runs the working clone. Use only when you
  need unreleased engine changes; prefer the registry otherwise.
- **Other machines (git head, no version):** `bun add -g git+<repo-url>` or
  `npm i -g git+<repo-url>` — the monorepo root exposes the `darkf` bin.

Avoid repeated source-tarball installs (`npm pack` + `bun install -g
<tgz>`, e.g. an `install:global` script): bun's global manifest
accumulates a duplicate dependency key per install until the resolver
fails with DependencyLoop.

Five names cover every path (one meaning each, defined in
`docs/glossary.json`): `cwd` — the invocation directory, where scripts and
agent runners run; `gitRoot` — the nearest ancestor of `cwd` containing
`.git`; `darkfRoot` — the main repository root holding `.darkf/`;
`workflowDir` — the folder holding `workflow.ts`; and `runDir` —
`<darkfRoot>/.darkf/run/<runId>/`. Every derivation lives in
`darkf/src/core/run-paths.ts`; call its exports instead of joining `.darkf`
by hand.

```bash
cd /path/to/target-repo
darkf start my-workflow "initial message"
```

When the invocation cwd is a linked worktree, `gitRoot` stays the worktree
the agents edit, while `darkfRoot` resolves to the main repository root.
The run's journal, registry entry and handoff files therefore live at the
main root and survive deletion of the worktree.

## Workflow references

`darkf run|start|render <ref>` resolves `<ref>` as:

1. a path (contains `/`, or an existing dir relative to cwd),
2. `<cwd>/darkf/<ref>` — the project's workflows folder,
3. `<darkf>/workflows/<ref>` — shipped with darkf.

A candidate counts only if it contains `workflow.ts`. `darkf workflows` lists
what is visible. Ship a reusable workflow with darkf by adding it to
`darkf/workflows/`; keep project-specific ones in the target repo's
`darkf/`.

**`darkf/` vs `.darkf/` — two directories, two different lifetimes.**
`darkf/<name>/` (no dot) is versioned workflow config: `workflow.ts`,
`scripts/` — commit it like any other source. `.darkf/` (dot-prefixed) is
darkf's own runtime/run-storage directory — the journal, handoff files and
the registry all land there, under `darkfRoot` — and is meant to be
gitignored wholesale. Putting workflow config under `.darkf/workflows/`
(the older convention) made a clean `.gitignore .darkf/` impossible without
also losing the workflow source; the two are split apart for exactly that
reason.

A run's folder under `darkfRoot`:

```text
.darkf/
├── registry/<runId>.json      pointer entry: runId, pid, cwd, gitRoot, workflowDir
└── run/<runId>/
    ├── process/               worker pid and captured stdout/stderr
    ├── record/
    │   ├── journal.jsonl      the event log (formatVersion 2)
    │   ├── handoff/           one result file per node visit
    │   └── artifacts/         checked-in files, one folder per visit
    ├── scratch/               workflow working files; the engine never reads it
    └── tasks.json             the run's task list, when the workflow writes one
```

`DispatchInfo.cwd` is the invocation cwd; `DispatchInfo.runDir` is the
run's own folder, and `info.dirs` holds `handoff`, `artifacts` and
`scratch`. Workflows that build run paths should read `info.runDir` (or
`info.dirs`) instead of joining `.darkf` onto anything.

## Use the built-in runners

`src/kit/agents/claude-code.ts` and `src/kit/agents/opencode.ts` implement the
handoff-file contract (the agent writes its result JSON into the visit's
handoff folder, `record/handoff/` under `runDir`), session resume, per-node
`agent: { model, permissionMode }` config (`model` is required), and
`def.timeoutMs`. Wire one in:

```ts
import { claudeCodeRunner } from "../../src/kit/agents/claude-code.ts";
export const agentRunner: AgentRunner = claudeCodeRunner;
```

Do not hand-roll stdout event parsing. A finished-but-unparseable agent answer
becomes a terminal crash; the handoff file contract exists precisely so the
result is structured. Prompts must NOT ask the agent to echo `event: x` in
prose — describe the semantics of each event and let the appended contract
text handle the mechanics.

Spawn gotchas baked into the runners (reproduce them in any custom runner):
- Resolve the binary with `Bun.which(...)` — PATH lookup can fail in the
  daemonized worker.
- A nonexistent `cwd` surfaces as spawn `ENOENT` — it reads like a missing
  binary but is a bad directory. When your runner throws ENOENT, print the cwd
  it used.

## Scripts get the handoff + DispatchInfo

A `script` node's default export receives `(handoff, info)` and returns a
`NodeResult`. `info.cwd` is the invocation cwd — the target repo — so a
script that must act on it (run `./gradlew check`, read files) uses
`info.cwd` and the workflow stays location-independent. Scripts that read
or write run files use `info.runDir`, which stays the run's own folder
under the main repository root even when `cwd` is a linked worktree.
Relay any fields a later node needs: nothing carries forward unless each
node re-emits it.

## Wrap review loops in a composite with maxCycles

Implement → verify → review loops can cycle. The engine counts cycles per
composite (`maxCycles`, crash kind `cycle-limit`) — a flat chain of siblings
has no cap. Put the loop states inside a composite:

```ts
Fix: { initial: "Implement", maxCycles: 8, states: { Implement: …, Verify: … } },
Review: { type: "agent", agent: { model: MODEL }, prompt: REVIEW_PROMPT, on: { done: EXIT, changes_requested: "Implement" } },
```

`status` flags a visit count ≥ 4 as a possible cycle. Real runs: 6 review
rounds happened before `done`; every round was a legitimate finding, but
nothing would have stopped round 30.

## Reviews must see untracked files

Agents drafting "helpful" extra files (specs for the next feature, scratch
notes) are invisible to `git diff`. Review prompts must say:

> Inspect `git status --porcelain` in addition to `git diff` — nothing beyond
> the named files may exist as part of this change.

## Preflight, report, and usage telemetry

- `darkf validate <ref>` — preflight before a run: workflow resolves + loads,
  state graph structure valid, every agent state resolves to a runner and a
  model.
- `darkf doctor` — environment only: agent binaries resolvable, cwd sane (it
  FAILS when run from inside the darkf checkout — the classic wrong-target
  mistake; the agent working directory is `cwd`, the invocation directory),
  plus the state of
  the bundled `darkf-*` skills per host — fixing skill drift is always
  `darkf setup`.
- `darkf report [--run <id>]` — per-dispatch efficacy/efficiency view from the
  journal: span, dispatch table (state / duration / outcome), visit histogram,
  crash reasons.
- **Live runtime**: open dispatches heartbeat the journal every 30s;
  `status` shows advancing `elapsed`, warns on stalls (warn-only — the
  supervisor reacts), and `monitor` prints compact `still running` pulses
  instead of nothing between transitions.
- **Usage records**: each agent attempt's cost + tokens become one
  `agent-usage` record in the journal; `report` summarizes them. Usage is
  telemetry about a dispatch, deliberately not part of the NodeResult data
  flow.

## Set `retries` on agent states

`maxAttempts = (def.retries ?? 0) + 1` — default 1, so one transient failure
(spawn hiccup, unparsable handoff, timeout) terminates the whole run. Give
long-running agent states `retries: 1`.

## Event design

`validEvents` is injected into the prompt; keep the set small and semantic
(`implemented` / `blocked`, `green` / `red`, `done` / `changes_requested`).
Use `EXIT` for terminal human gates (`blocked`) — a crash is not a verdict,
and neither is a blocked agent: exit cleanly and let a human re-enter.

### The `disputed` event — anti-appeasement gate

A reviewer agent can demand something subtly wrong, and an implementer agent
will comply if compliance is the only surviving path. Two agents agreeing on
a wrong idea is the failure mode tests cannot catch. Give the implementer a
reserved `disputed` event: when a review demand contradicts the spec, it
objects — demand + spec-grounded rationale in `output` — and the workflow
routes `disputed` to `EXIT`. The run ends with the disagreement recorded for
a human, never papered over. Compliance must never be the only path.
