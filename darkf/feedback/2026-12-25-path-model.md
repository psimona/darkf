# Run feedback — path-model

- Date: 2026-12-25 (run 09:05 UTC to 11:09 UTC, 124 min)
- Engine/workflow: darkf dev-loop, per-node opencode runner on `zai-coding-plan/glm-5.3-flash`
- Run: `f2fe2c05-d514-4d6f-a9fc-ce29c26abd7d`
- Final outcome: succeeded. All 9 plan tasks implemented and approved. Document ran after `plan_exhausted`. Finish fast-forwarded master in the main checkout to `5673610` ("feat: path-model") on the first attempt; MergeRepair never ran. The branch `feature/path-model` is kept and stays checked out in the linked worktree.
- Scopes: The clean path model shipped per docs/specs/path-model — rewritten path resolution (`darkf/src/core/run-paths.ts`), the journal format-version gate (`JOURNAL_FORMAT_VERSION` 2 with `UnsupportedJournalVersionError`), and run-registry resolution with terminal write-back (`darkf/src/kit/registry.ts`). Engine, CLI, the OpenCode plugin, docs, and skills moved to the new paths. 68 files, +1,612/−835, landed as one commit.

## What worked

- 8 of 9 tasks passed Test on the first attempt; the ninth needed one Fix cycle. Review approved every task on its first pass — no `changes_requested` in the whole run.
- The journal version gate did what REQ-12/A-2 said: the 9 red tests were all in the stale test fixture, none in product code. The gate caught the mismatch on the first full test run.
- Landing needed no repair. The fast-forward rails from the daemon-hook fix worked from a linked worktree: master untouched before the merge, `--ff-only`, branch kept where it is checked out.
- The plan validator caught a bad first plan. The nudge recovered it inside the same node in about 20 seconds; `ValidatePlan` then passed immediately.
- Recorded cost is 0 on all 21 agent nodes. Usage records show ~1.52M input tokens and ~104k output tokens.

## Failures and root causes

1. The first plan failed validation (`node-nudge`, reason `validation-failed`). The journal does not record which check failed; the same node re-planned and passed on the next check. Cost: one nudge round, about 4 minutes of wall time, no extra node spend.
2. Task 2's Test failed: 9 red tests, all in `darkf/src/kit/registry.test.ts`, one root cause. The fixture `start()` helper hard-coded journal `formatVersion: 1`, and path-model raised the supported version to 2, so `parseJournal` threw `UnsupportedJournalVersionError` on every fixture journal; resolution then failed or skipped the write-back. The Fix node pointed the fixture at `JOURNAL_FORMAT_VERSION` from core. No production code changed. Cost: one Fix node (~43k in / 2k out tokens) plus a full re-test pass, about 10 minutes of wall time.

## Notes

- The run journal lives at `.darkf/run/<runId>/record/journal.jsonl`, next to the handoffs under `record/` — not at the run root.
- `JOURNAL_FORMAT_VERSION` is now 2 and `parseJournal` rejects every other version. Never hard-code a journal version in tests or scripts; import the constant from core.
- master sits at `5673610`; `feature/path-model` still holds the worktree checkout. Rebase onto master, or restart from it, before the next feature in this worktree.
- The review gate added no rework this run — all 9 tasks approved first pass. Keep it as is.
- Old-shape registry entries are skipped, not repaired (A-1). Runs listing nothing after an upgrade should check for old field names first.
