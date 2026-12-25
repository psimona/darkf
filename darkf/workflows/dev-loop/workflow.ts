import { DONE, type WorkflowDef } from "@psimona/darkf/src/core/index.ts";
import { opencodeRunner } from "@psimona/darkf/src/kit/agents/opencode.ts";
import {
  documentOutput,
  feedbackOutput,
  fixOutput,
  implementOutput,
  mergeRepairOutput,
  planOutput,
  reviewOutput,
} from "./output-types.ts";

// dev-loop — begin → PlanPhase{plan → validate} → (dispatch →
// Task{implement → test → [fix → test]* → review → mark done})* →
// document → Landing{finish → [merge-repair → finish]*} → feedback.
//
// The darkf-on-darkf pilot, expanded after its first real run built the CLI
// self-update feature (docs/specs/_built/self-update/). Shape ported from
// a sibling project's build-backend: Begin cuts the feature branch, Finish
// squash-merges onto master with a sibling project's rails, Feedback writes the run
// retrospective under darkf/feedback/.
//
// Run from the target repo root with the released engine from the npm
// registry (never the workspace symlink — doctor's selfRoot guard fails
// inside the checkout; never a source-tarball install — repeated
// install:global runs corrupt bun's global manifest with duplicate
// dependency keys):
//
//   bun install -g @psimona/darkf@latest   # released engine; the working
//                                          # tree's workflow rides the branch
//   darkf validate darkf/workflows/dev-loop
//   darkf start darkf/workflows/dev-loop "<slug>: what the run does" --allow-dirty-workflow
//
// The feature to build is the run's start message: its text before the
// first ":" must be the feature's spec folder name under docs/specs/.
// Begin reads that slug from the run journal's workflow-start record,
// checks the spec folder exists, and cuts feature/<slug>. The branch then
// carries the slug for every later node — agent prompts re-derive it as
// the branch name minus its feature/ prefix, and scripts read it from
// git. No file is edited per feature. Resume is the fresh-run
// semantics: a second run on an already-implemented tree verifies and ships
// it. Finish archives the spec to docs/specs/_built/<slug> in the same commit.
// The human curates what the workflow leaves behind (roadmap entry, feedback
// note).
//
// Three bounded-loop composites, not one shared "whole build" composite,
// because they bound three unrelated kinds of backward routing (Bounded
// loops rule, darkf-writing-workflows) and need very different maxCycles
// budgets:
//
// - PlanPhase: Plan (an agent — distilling free-form spec prose into a
//   task list takes judgment, not parsing) emits a candidate TaskList in
//   its output, reusing darkf-core's existing shared vocabulary
//   (docs/specs/_built/task-list-json/spec.md) rather than a one-off
//   shape. ValidatePlan (a script) runs parseTaskList on it and, once
//   valid, persists it at the canonical .darkf/run/<runId>/tasks.json — a
//   script gets info.runDir to compute that path; a static
//   agent prompt cannot interpolate a per-dispatch runId. An invalid
//   candidate loops back to Plan; budget is a small, fixed number of
//   retry rounds.
//
// - Dispatch/Task is the item-loop shape (darkf ships no helper for it, so
//   this hand-rolls the algorithm), with
//   Dispatch kept OUTSIDE the Task composite on purpose. Dispatch (a
//   script) is the node that actually walks the plan — it picks the
//   first "pending" task out of tasks.json, flips it "in-progress", and
//   hands it to Implement as the one thing to build this pass. Task is
//   the per-task lane: Implement → Test → (Fix → Test)* → Review →
//   MarkDone. Review (an agent, reads tasks.json itself to find the
//   in-progress task — it never receives it via handoff, which is
//   several hops away by the time Review runs) verifies the task's claim
//   against the actual working tree and never edits anything; MarkDone
//   (a script) does the one mechanical write that follows an approval,
//   then routes back out to Dispatch for the next task — a flat edge
//   across the composite boundary (buildRegistry is one flat map keyed
//   by state id; routing doesn't care which composite either side lives
//   in).
//
//   That flat edge is what makes the sizing per-task instead of
//   per-plan: every time Dispatch (outside Task) hands off into Task
//   again, that is a fresh entry into the composite, because the engine
//   resets a composite's cycle counter whenever the immediately
//   preceding dispatch's scope did not already include it
//   (CompositeStateDef.maxCycles's doc, src/core/types.ts). Task's
//   maxCycles below therefore budgets one task's worst case only, never
//   multiplied by how many tasks the plan turns out to have. Dispatch
//   itself carries no maxCycles of its own — the engine-wide maxSteps is
//   the only backstop on the item-to-item loop, so
//   the item-loop shape has no automatic maxCycles wiring: a workflow
//   author still sizes a lane's
//   own budget by hand, but never has to also guess the plan's total
//   size to do it. This replaces the pilot's original shape, where
//   Dispatch lived inside the same composite as the lane and the budget
//   had to cover the whole plan — sized for "≤8 tasks × ≤9 dispatches,"
//   it crashed on cycle-limit the first time a real plan came out to 17
//   tasks, even though no single task was anywhere near a runaway.
//
// - Landing: Finish (a script) archives docs/specs/<slug> to
//   docs/specs/_built/<slug>, squash-merges the feature branch onto master,
//   and refuses the squash when master moved mid-run (the ancestor check in
//   finish.ts). That refusal is the normal case when
//   features land in parallel (run 3c560cb7: herdr-statusline built
//   while agent-telemetry landed on master), so merge_failed routes to
//   MergeRepair — an agent-owned merge of master into the feature
//   branch, replacing the hand merge the refusal used to demand. The
//   agent has commit authority on the feature branch only; master is
//   touched by Finish's own squash, as before. `repaired` routes back to
//   Finish, never past it: the repair agent confirms `bun run check`
//   green itself, but Finish re-checks the rails (ancestor, branch) and
//   owns the squash. `unrepaired` gives up to a human — that is today's
//   merge_failed outcome, unchanged. maxCycles counts leaf dispatches:
//   the initial pass costs 1 (Finish), each repair round costs 2
//   (MergeRepair + Finish retry). 7 funds the initial pass and three
//   repair rounds — beyond that, three failed merges say the branches
//   need a human, not a fourth round.
//
// Every node's only shared channels are the repo itself (files, git diff,
// the spec docs, the run's tasks.json) and the one-hop handoff — matching
// PHILOSOPHY.md: nothing rides along for free. A node several hops past
// whoever produced something it needs (Review past Dispatch; Document past
// everything) rediscovers it from disk — "the task with status
// in-progress," "the directory under the main repository's .darkf/run/
// with the latest mtime" — never by a value hand-threaded through every
// intervening node's output.
// See darkf-writing-workflows's "Keep prompts feature-agnostic". The same
// tasks.json also feeds the OpenCode plugin's live "tasks nn/mm" tab for
// free, since MarkDone flips a task's status the moment its claim is
// actually verified, not merely claimed.

export const agentRunner = opencodeRunner;

const MODEL = "zai-coding-plan/glm-5.3-flash";

// The feature slug rides on the branch name (feature/<slug>, cut by Begin
// from the run's start message). Prompts below never hard-code it: they
// re-derive it as the branch name minus its feature/ prefix.
const SLUG_RULE = `The feature slug is the current git branch name minus its \`feature/\` prefix, and the contract lives at docs/specs/<slug>/ — run \`git branch --show-current\` if the slug is not obvious from context.`;

const RUN_STORAGE_RULE = `Run files live under the main repository root's \`.darkf/run/\`, next to its \`.git\` directory. If you are in a linked worktree, find that root with \`dirname "$(git rev-parse --git-common-dir)"\`.`;

export const workflow: WorkflowDef = {
  initial: "Begin",
  states: {
    Begin: {
      type: "script",
      file: "begin.ts",
      retries: 1,
      on: { started: "Plan", branch_failed: DONE },
    },
    PlanPhase: {
      initial: "Plan",
      // Two dispatches per round (Plan, ValidatePlan); budget three full
      // retry rounds. Unrelated to Task's budget — see the top comment
      // on why these are two composites, not one.
      maxCycles: 6,
      states: {
        Plan: {
          type: "agent",
          outputType: planOutput,
          agent: { model: MODEL },
          retries: 1,
          prompt: `You are planning this run's feature. ${SLUG_RULE} Do not write or modify any code.

Read docs/specs/<slug>/. It holds the contract as either a single spec.md, or a split prd.md (requirements) + design.md (implementation) pair — read whichever is present.

Distill the contract into one TaskList JSON object (shape: id, optional spec: { prd?, design? }, requirements?: TaskRequirement[], tasks: Task[] — TaskRequirement is { id, kind: "req"|"nfr"|"ng", text, priority? }; Task is { id, title, status, satisfies?, files?, priority? }; priority is one of "must"|"should"|"could"|"won't"; status starts "pending" for every task):

- requirements: one entry per concrete requirement, NFR, or non-goal in the contract, kind "req"/"nfr"/"ng" accordingly, text stated the way the contract states it — don't paraphrase, don't add anything beyond it.
- tasks: one entry per concrete file to create or change and concrete behavior to add that the contract calls for. Each task's satisfies lists the requirement ids it implements. id is a short kebab-case slug; title is one line.
- Each task's files lists every repo-root-relative path the task may create or change — its declared scope. Include fallout files outside the task's main surface: tests of modules it re-points, docs or plugin files that reference what it renames or deletes. A later task that must edit a file an earlier task touched still names that file in its own files list. Implement steps are held to this list, so an unlisted path is work the task may not do.

Put this object directly in your output — do not write any file yourself; the next step persists and validates it.

Finish with event "planned". If the contract is missing, contradictory, or too vague to distill a concrete task list from, finish with event "blocked" and the reason.`,
          on: { planned: "ValidatePlan", blocked: DONE },
        },
        ValidatePlan: {
          type: "script",
          file: "validate-plan.ts",
          retries: 1,
          on: { valid: "Dispatch", invalid: "Plan" },
        },
      },
    },
    Dispatch: {
      type: "script",
      file: "dispatch.ts",
      retries: 1,
      on: { next_item: "Implement", plan_exhausted: "Document", blocked: DONE },
    },
    Task: {
      initial: "Implement",
      // Sized for one task's worst case only (Implement + Test + 2
      // Fix/Test rounds + Review + MarkDone = 8), with a 1.5 slack
      // factor: 8 * 1.5 = 12. Dispatch is deliberately outside this composite (see
      // the top comment) so this budget resets fresh on every task,
      // never multiplied by the plan's task count.
      maxCycles: 12,
      states: {
        Implement: {
          type: "agent",
          outputType: implementOutput,
          agent: { model: MODEL },
          retries: 1,
          prompt: `Implement exactly the one task you were handed for this feature — see "Input from the previous step" below for its id, title, and which requirements it satisfies. Nothing else. ${SLUG_RULE}

First read docs/specs/<slug>/. It holds the contract as either a single spec.md, or a split prd.md (requirements) + design.md (implementation) pair — read whichever is present. Use it to understand what the handed-off task actually requires; its locked decisions and explicit non-goals bound the work.

Resume semantics: if the working tree already implements this task, verify it instead of re-implementing.

Stay inside the files your task declares — everything it may create or change is in its files list. If the work turns out to need a path outside that list, make the smallest change that unblocks the declared scope and name the file and reason in your output.

Create a test file in the same task for every new source file you add — the coverage gate enforces its threshold per file, so a new file without tests fails the whole gate even with every test passing.

Run the formatter on every file you touched before you finish — for this repository, \`bunx biome check --write <files>\`. Four gate failures in the journal run were formatting and import-sort alone; the Test step should never see them.

Do not commit. Do not touch tasks.json — Review verifies your claim and MarkDone updates it once that verification passes.

Finish with event "implemented". If the task cannot be implemented as specified, finish with event "blocked" and put the reason in the output. If a review demand contradicts the spec, finish with event "disputed" and ground the objection in the spec text.`,
          on: { implemented: "Test", blocked: DONE, disputed: DONE },
        },
        Test: {
          type: "script",
          file: "test.ts",
          retries: 1,
          on: { passed: "Review", failed: "Fix" },
        },
        Fix: {
          type: "agent",
          outputType: fixOutput,
          agent: { model: MODEL },
          retries: 1,
          prompt: `You are repairing this feature's implementation after a failed gate. ${SLUG_RULE}

The handoff you received carries either the failing tail of "bun run check" or the reviewer's change list. Read docs/specs/<slug>/'s contract (spec.md if present, otherwise prd.md + design.md). Fix the code minimally. Do not redesign. Do not commit.

Finish with event "fixed". If the failure exposes a spec defect you cannot resolve in code, finish with event "blocked" and the reason. If the demand contradicts the spec, finish with event "disputed" and ground the objection in the spec text.`,
          on: { fixed: "Test", blocked: DONE, disputed: DONE },
        },
        Review: {
          type: "agent",
          outputType: reviewOutput,
          agent: { model: MODEL },
          retries: 1,
          prompt: `You are an independent reviewer. Do not modify any files.

${RUN_STORAGE_RULE} Find the run directory under .darkf/run/ with the latest mtime and read its tasks.json. Find the one task whose status is "in-progress" — that is the task just implemented and tested. A task reaching you is a claim to verify, not a fact to trust:

- inspect git status --porcelain in addition to git diff — agent-authored new files are invisible to git diff alone
- read docs/specs/<slug>/'s contract — the slug is the current branch name minus its \`feature/\` prefix (spec.md if present, otherwise prd.md + design.md) — for what each id in the task's "satisfies" list actually requires, and confirm the working tree genuinely satisfies every one of them
- confirm every changed and new file sits inside the task's declared scope (its files list) — an edit outside the list is a required change unless the implementer's output names the file and justifies it
- for each source file the task created, confirm a test file exists for it — the coverage gate enforces its threshold per file, and a new file without tests fails it even with all tests passing
- you may run the project's own test/lint commands yourself

Approve only if the task's claim holds in full. Otherwise list every required change concretely in the output.

Finish with event "approved" or event "changes_requested".`,
          on: { approved: "MarkDone", changes_requested: "Fix" },
        },
        MarkDone: {
          type: "script",
          file: "mark-done.ts",
          retries: 1,
          on: { marked: "Dispatch" },
        },
      },
    },
    Document: {
      type: "agent",
      outputType: documentOutput,
      agent: { model: MODEL },
      retries: 1,
      prompt: `You are updating user-facing documentation for this run's feature, after every task in its plan was implemented and independently reviewed. Do not modify code or tests. ${SLUG_RULE}

Read docs/specs/<slug>/spec.md (or prd.md/design.md when present) for what the feature does, and run git diff master plus git status --porcelain to see what shipped.

Docs must match the spec when this run lands — drift accumulates one stale page at a time. Update everything the feature's surface touches:
- README.md — CLI flags/commands, plugin behavior, setup steps that changed
- packaged docs under darkf/docs/ — the site renders from these files, so they are the docs:
  - reference/cli-commands.md for any CLI surface change (new command, flag, exit code, default)
  - the guides and concepts pages the feature's surface touches — re-read them and fix stale paths, stale command names, and claims the feature made wrong
  - start-here/install.md when setup, packaging, or install steps changed
- cross-references anywhere in darkf/docs/ or README.md that now point at moved or renamed paths

Do NOT touch: ROADMAP.md, darkf/feedback/, docs/specs/ (Finish archives the spec; the roadmap entry is human curation), any file under darkf/src/ or darkf-opencode-plugin/.

If nothing user-facing changed and no doc drifted, finish with event "skipped" and put the one-line reason in the output. Otherwise make the edits and finish with event "documented". If the docs cannot be updated (for example the site is broken), finish with event "blocked" and the reason.`,
      on: { documented: "Finish", skipped: "Finish", blocked: DONE },
    },
    Landing: {
      initial: "Finish",
      // Sized per the Landing comment above: 1 (initial Finish) + 3 ×
      // 2 (MergeRepair + Finish retry) = 7. Merge repair is unrelated
      // backward routing to the task lane's — its own composite, own
      // budget.
      maxCycles: 7,
      states: {
        Finish: {
          type: "script",
          file: "finish.ts",
          retries: 1,
          on: { merged: "Feedback", merge_failed: "MergeRepair" },
        },
        MergeRepair: {
          type: "agent",
          outputType: mergeRepairOutput,
          agent: { model: MODEL },
          retries: 1,
          prompt: `You are the Merge Repair agent. The \`failure\` in context says why Finish refused the squash-merge — normally that master moved since the feature branch was cut. ${SLUG_RULE} Repair exactly that case. On any other failure (a red tree you cannot make green, a dirty tree with foreign changes, a missing branch) give up instead of forcing it.

Work on the feature branch — your working directory is already on it:

1. Run \`git merge master\`. Resolve every conflict by hand, keeping both sides' intent — read the spec at docs/specs/<slug>/ first for what this branch was building. When a file was renamed on one side and edited on the other, carry the edit into the renamed path and drop the old path.
2. Hunt the semantic breaks a clean textual auto-merge hides: for every file both sides touched, check that every import still resolves. An API the other side removed stays removed — port the surviving caller to the replacement instead of resurrecting the removed dependency.
3. Confirm with \`bun run check\` from the repo root, and fix until it is green.
4. Commit the merge: keep git's generated message, or extend it naming what you resolved and why.

You have commit authority on the feature branch only — Finish owns the squash to master. Do not touch tasks.json.

Finish with event "repaired" and output { "repaired": true, "summary": "<what you resolved>" } once the merge is committed and \`bun run check\` is green. Finish with event "unrepaired" and output { "repaired": false, "summary": "<why you gave up>" } otherwise.`,
          on: { repaired: "Finish", unrepaired: "Feedback" },
        },
      },
    },
    Feedback: {
      type: "agent",
      outputType: feedbackOutput,
      agent: { model: MODEL },
      retries: 1,
      prompt: `Write the run retrospective for this dev-loop run, in the style of a post-run feedback note. ${SLUG_RULE}

Read this run's journal by id, not by date: the input from the previous step carries the runId and the journal path under .darkf/run/<runId>/record/journal.jsonl (one JSON event per line). If the input carries no runId, fall back to the run directory under .darkf/run/ with the latest mtime. ${RUN_STORAGE_RULE} Also run git log -3 --oneline to confirm the merge. The input may instead say the landing failed (event unrepaired): the branch holds finished, reviewed work that master never received — say so plainly in Final outcome and Scopes (what shipped, what did not, and the refusal reason), and write the same sections from the journal.

Write darkf/feedback/<date>-<slug>.md — <date> is today's date in YYYY-MM-DD (run \`date +%F\`) and <slug> is the feature slug — with exactly this shape:
- a "# Run feedback — <title>" heading
- bullet fields: Date, Engine/workflow (darkf dev-loop), Run (the runId from the journal), Final outcome, Scopes (one line on what shipped)
- a "## What worked" section — factual bullets only
- a "## Failures and root causes" section — numbered, with cost where visible; write "none observed" if empty
- a "## Notes" section — anything the next run of this workflow should know

Do not modify any other file. Do not commit. Finish with event "recorded". If the journal is unreadable, finish with event "skipped".`,
      on: { recorded: DONE, skipped: DONE },
    },
  },
};
