# Run feedback — opencode-provider-error

- Date: 2026-12-02
- Engine/workflow: darkf dev-loop (claude-code runner, gate run as `.darkf/dev-loop-opencode-errors/gate.sh`)
- Run: cb944d27-a3ab-4d8c-8c2e-f60515c49d21
- Final outcome: all three plan tasks done and Document succeeded; Feedback is the last step. Nothing is committed or merged. The changes are in the working tree on `fix/opencode-provider-errors`.
- Scopes: darkf 0.8.2 — the opencode runner parses provider `error` events from stdout, puts the provider message in the crash reason, and classifies quota and rate-limit error types as usage-limit. Plus a 0.8.2 changelog entry and a failure-modes doc update.

## What worked

- All three tasks completed. Each Test step passed on its first run and each Review approved on its first pass, so Fix never ran.
- No journal event records a crash or failure, and no dispatch went past attempt 1.
- The plan validated on the first try with three tasks.
- The gate reported 342 pass, 0 fail in every Test step, using `gate.sh` rather than `bun run check`.
- `package.json` was left untouched, as required. Every Review checked it.
- Changed files: `darkf/src/kit/agents/opencode.ts` (+69), `opencode.test.ts` (+75), `darkf/CHANGELOG.md` (+14), `darkf/docs/concepts/failure-modes.md` (+10/-2).
- The Document step added the provider error events and the waiting vs non-waiting types to `failure-modes.md`.
- About 6 minutes from run start to the end of Document (23:14:18 to 23:20:11). The 8 agent dispatches before Feedback recorded $1.12 and 41 turns in the run's `usage/` files.

## Failures and root causes

none observed

## Notes

- The first Implement task already wrote the 0.8.2 changelog entry. The third task (`changelog-0-8-2`) and the Document step found it present and added nothing. The plan could drop the separate changelog task, or the first task could leave the changelog out.
- The first task and the second task both claim the parsing and classification work. Task 2's Implement summary repeats task 1's, so the split between "crash reason" and "usage-limit" was not real in the code. Plan one task for `opencode.ts` next time.
- `docs/specs/per-node-runner/` is untracked and is not part of this run. Keep it out of the commit for this fix.
- Before committing: the diff touches four files. The Document step did not run the gate, since it only changed docs.
