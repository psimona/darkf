# Run feedback — per-node-runner

- Date: 2026-11-29
- Engine/workflow: darkf dev-loop (one-off copy in `.darkf/dev-loop-per-node/`, claude-code runner on `claude-sonnet-5-5`, no Begin/Finish)
- Run: 3116fe1e-1a1f-4d35-83c7-b7640bcd2d61
- Final outcome: all seven plan tasks done and Document succeeded; Feedback is the last step. Nothing is committed or merged. The changes are in the working tree on `docs/per-node-runner-spec`.
- Scopes: darkf 0.8.0 — per-state `runner` and `agentRunners`, a workflow-level default `agent` bag, a required model on every agent state (breaking), runner recorded in the journal and `darkf report`, plus docs and a new changelog.

## What worked

- All seven tasks completed. Each Test step passed on its first run and each Review approved on its first pass, so Fix never ran.
- No journal event records a crash, and no dispatch went past attempt 1.
- The plan validated on the first try, with 7 tasks (limit 8) and 53 requirements.
- Task order kept the gate green after every task. The required-model check landed in the same task as the model pins in examples, the shipped workflow and test fixtures.
- Passing tests in the gate rose from 295 after task 1 to 325 after task 5, and stayed there for the docs and release tasks. Each of those gate reports shows one failure, the known tarball smoke test.
- Implement and Review steps named the work left to later tasks, and the later tasks picked up the CLI, model-check and release items.
- The release review ran `src/cli/tarball.test.ts` with a real npm from nvm on `PATH`: 1 pass. It also ran `darkf validate` on every directory in `darkf/workflows` and `darkf/examples`, all exit 0.
- The Document step edited six packaged pages, including the three that task 6 and its review flagged for stale `agentRunner` wording.
- About 22 minutes from run start to the end of Document (20:54:05 to 21:16:12). The 16 agent dispatches before Feedback recorded $6.09 and 203 turns in the run's `usage/` files.

## Failures and root causes

none observed

## Notes

Before committing:

- `darkf/CHANGELOG.md` is new and untracked. Include it in the commit. It is not in the `files` list of `darkf/package.json`, so it does not ship in the tarball. Shipping it also means updating the entry set asserted in `tarball.test.ts`.
- `docs/specs/per-node-runner/handoff.md` is untracked and was written before implementation. Its state table (version 0.7.1, nothing implemented) is out of date. Decide whether it belongs in the commit.
- `validateWorkflow` gained an optional fourth argument, `defaultAgent`, beyond the spec's third argument. Review accepted it. Changed after the run: it now takes the `WorkflowDef` in place of `initial`, so there is no fourth argument.
- The docs site was not built, and new doc samples were checked by reading, not executed.

Open items reported by the run (not fixed unless marked):

- Race in `darkf start`: `startCmd` writes the registry entry only after it sees the worker's ready file, while `workerCmd` merges `agentRunnerKind` right after writing that file. The merge can find no entry, and a very fast run's final status can be overwritten with `running`. The review confirmed by reading that the ordering allows it.
- `darkf report` without `--run` exited 1 after a finished foreground run (seen while writing the task 5 CLI test; cause not investigated).
- `docs/agent-workflows.md:119` still says `validate` checks for an `agentRunner` export. Review also noted an agent state fragment near line 101 with no model. The file is outside `darkf/docs/`, so neither the docs task nor Document covered it. Fixed after the run.
- The `NodeStatus` snippets in `reference/core-types.md` and `concepts/failure-modes.md` say `sessionId` on the running phase; `types.ts` has `agentSessionId`. Fixed after the run.
- `concepts/node-types.md` said the built-in runners classify usage limits; `claudeCodeRunner` does not (listed under the spec's related gaps). The page was corrected after the run.

For the next run:

- `gate.sh` tolerates only the tarball smoke failure. That test stops at `npm pack` under the npm shim, so its install, setup, doctor and render assertions do not run in the gate. Putting the nvm npm on `PATH` for the gate may remove the exception.
- The Test step's output tail shows installer output and the tarball failure, not the pass count. Pass counts above come from the Implement and Review reports.
- `groma agent-instructions` needs `bun --bun` on this machine (no `node` binary).
- The handoff note says a consumer repository is waiting for this feature. It installs from a local tarball, so it needs the change committed as appropriate, `bun run pack:local` and a dependency bump. Tell the user once it ships; that repository is not to be edited from here.
