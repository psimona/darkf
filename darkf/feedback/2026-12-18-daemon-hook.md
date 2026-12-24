# Run feedback — daemon-hook

- Date: 2026-12-18 (successful run 18:18 UTC to 19:11 UTC, 53 min; two aborted pre-flight runs at 18:10 and 18:12)
- Engine/workflow: darkf dev-loop, agents on an OpenCode model via the opencode runner
- Runs: `ea559989-e8bb-4fe7-8634-408520d1ec18` (the build), preceded by `6f1a11c6` and `6a95875f` (both aborted in `Begin` within seconds), plus the spec runs that produced prd and design
- Final outcome: succeeded. All 10 plan tasks implemented, Review approved, Document done. Finish could not reach master (checked out in the foreign worktree `/path/to/darkf`); MergeRepair diagnosed it and correctly refused. The human landed the verified fast-forward (`b4aa109` → `1c8b0f7`) after patching dev-loop to do it itself next time.
- Scopes: The daemon hook shipped — `daemon-start.ts` (detached spawn helper), `daemon-version.ts` (daily version cache), `login-source.ts`, `status-client.ts` (2-second budget), `reporting-block.ts`, `daemon-types.ts`, the offline mock daemon (`darkf/src/test/mock-daemon.ts`, 314 lines), ~2,600 lines of tests across six new files, and the committed spec under `docs/specs/_built/daemon-hook/`.

## What worked

- The pre-flight gate is cheap insurance: both bad trees were rejected in seconds with zero agent spend, before any dispatch.
- All 10 plan tasks passed Test; the one Review rejection was fixed and approved on the next pass. The gate chain stayed green throughout.
- MergeRepair's diagnosis was exact: it read the git refusal, checked whether master had moved (it had not — `b4aa109` is an ancestor), and refused to reach into the foreign checkout because that is outside a run's authority. `repaired: false` with the reason is the honest outcome.
- The spec workflow's owner gates did their job: the word cloud, the two prd contradictions, and the login/logout failure behavior were all locked by the human, and the lanes repaired everything else themselves.
- The opencode runner completed the whole design lane and the whole build (62 nodes) without a provider failure. Recorded cost is 0; usage records show ~16.3M input tokens (most cached) and ~103k output tokens.

## Failures and root causes

1. Run `6f1a11c6` died in `Begin`: `TS2688: Cannot find type definition file for 'bun-types'`. Root cause: the linked worktree had no `node_modules` — nobody had run `bun install` in it. The gate refused cleanly; no branch was cut.
2. Run `6a95875f` died in `Begin`: biome rejected the formatting of `docs/specs/_built/daemon-hook/research/concepts.json`, committed unformatted by the spec workflow's handoff lane. Root cause: the handoff commit ran no formatter. `bun.lock` was also dirty from the post-run-1 `bun install`.
3. The design lane crashed before any of this: the claude runner exited 1 with an empty error message on two attempts (`128e9322`). Root cause unknown — the engine captured no stderr. Workaround: `SPEC_WORKFLOW_RUNNER=opencode` with an OpenCode model pin.
4. Landing failed: `git checkout master` was refused because master is checked out in the main worktree. Root cause: dev-loop assumes its run worktree holds master, which is false for every linked worktree. Fixed in-workflow (see actionables).
5. The Feedback node never ran: Landing ended `unrepaired`, so the workflow wrote no retrospective. This file is the hand-written replacement.

## Actionables

1. Done — dev-loop lands by fast-forward when a linked worktree holds master (`074f52c`, `1c8b0f7`, on master). Rails: master must be an ancestor, the merge is `--ff-only`, and any overlap between the holding worktree's dirty paths and the merge's changed paths still refuses.
2. `Begin` should bootstrap the tree before gating: run `bun install` when `node_modules` is missing, or the pre-flight failure should name `bun install` as the fix. Either way, run 1's failure should have self-healed or self-explained.
3. The spec workflow's handoff commit should run `biome check --write` on `docs/` before committing, or dev-loop's `Begin` should auto-fix formatting instead of failing on it. This is the same churn the journal retro recorded; four of five gate failures there, one here.
4. A run that ships nothing still ends with journal outcome `succeeded` (`branch_failed` and `unrepaired` both routed to a green end). The engine should record shipped vs. not — a run-resilience ticket.
5. A runner that exits 1 with no message leaves no trace. The engine should capture the runner's stderr into the node-crashed record — also a run-resilience ticket.
6. A run whose Landing ends `unrepaired` skips Feedback. If the retro is worth having, the workflow should write it on every terminal state, not only on `merged`.
